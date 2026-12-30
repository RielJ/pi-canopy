import type { Capabilities } from "@pi-canopy/shared/harness";
import type {
  ThreadRowsMessage,
  ThreadStreamMessage,
  ThreadToolOutputMessage,
} from "@pi-canopy/shared/sync/sync";
import type { AssistantPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type {
  AssistantRow,
  LiveRow,
  TranscriptRow,
} from "@pi-canopy/shared/transcript/transcript-rows";
import type { UsageView } from "@pi-canopy/shared/usage";
import type { HarnessEvent } from "@/features/harness/port/events";
import type { ReplyId } from "@/features/harness/port/ids";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import { assistantRowFrom, hasRunningCall } from "./rows-from-entries";
import { userRowsFrom, type ViewOf } from "./user-rows";

/** What the stream sends a thread's subscribers. */
export type LiveStreamMessage = ThreadRowsMessage | ThreadStreamMessage | ThreadToolOutputMessage;

/** How long deltas of one part gather before they go out as one `thread.stream` (stream rule c). */
export const COALESCE_MS = 50;

/** Lines of a running tool's output the stream keeps and sends; older lines count in `droppedLines`. */
export const TOOL_TAIL_MAX_LINES = 200;

/** Runs `callback` after `ms` and returns the cancel. Injected so tests never wait on real time. */
export type Schedule = (callback: () => void, ms: number) => () => void;

const realSchedule: Schedule = (callback, ms) => {
  const handle = setTimeout(callback, ms);
  return () => clearTimeout(handle);
};

export interface LiveStreamOptions {
  readonly threadId: string;
  readonly capabilities: Capabilities;
  /** The `seq` of the next entry the harness saves: the saved entry count when the stream starts. */
  readonly nextSeq: number;
  readonly emit: (message: LiveStreamMessage) => void;
  readonly schedule?: Schedule;
  /**
   * Wall clock in ms. Given: the turn's last reply carries `durationMs`, from the `turnStarted` the
   * stream saw to the moment the reply became the turn's end (F50). A message that arrives in the
   * turn starts the count again, as in a saved transcript. Absent: the entry's own `elapsedMs`.
   */
  readonly clock?: () => number;
  /**
   * The transcript read the stream starts after; its last entry sits at `nextSeq - 1`. A subscriber
   * listens before it reads (F51), so events from before the read reach the stream too: an entry
   * this read already has keeps its position instead of taking a new one.
   */
  readonly saved?: readonly TranscriptEntry[];
  /** Which user entries core sent; it also gets the event's request id. */
  readonly viewOf?: ViewOf;
}

/** The failure row's text: a short sentence, then the harness's message. */
export function failureText(message: string): string {
  const detail = message.trim();
  return detail === "" ? "The turn failed." : `The turn failed: ${detail}`;
}

type AssistantEntry = Extract<TranscriptEntry, { readonly kind: "assistant" }>;

/** The reply on screen. `replyId` null: a placeholder that only carries a retry notice. */
interface LiveReply {
  readonly key: string;
  readonly seq: number;
  readonly replyId: ReplyId | null;
  readonly parts: AssistantPart[];
  retry?: LiveRow["retry"];
}

/**
 * A reply the harness saved, kept for the turn: a call of it can end after the swap (pi runs tools
 * after `message_end`), and its row is upserted again then. `turnEnd` and `usage` are what the
 * subscribers hold.
 */
interface SavedReply {
  entry: AssistantEntry;
  readonly seq: number;
  turnEnd: boolean;
  usage: UsageView | null;
  durationMs?: number;
}

/** A running tool's output tail: `sent` is what the subscribers hold. */
interface ToolTail {
  text: string;
  dropped: number;
  sent: { text: string; dropped: number };
}

function liveKey(replyId: ReplyId): string {
  return `live:${replyId}`;
}

/**
 * Turns one session's `HarnessEvent`s into the sync messages that keep a thread's rows current,
 * under the stream protocol in `sync.ts`:
 * (a) a part is upserted into the live row before any stream message for it: a part's first delta
 *     goes out in the row, only later deltas stream;
 * (b) every upsert carries all text so far;
 * (c) deltas of one part gather for `COALESCE_MS` and go out before any upsert of the row;
 * (d) the live row stays until the reply is saved; then one `thread.rows` removes it and upserts the
 *     assistant row.
 *
 * Call `flush` before reading or dropping the stream; `dispose` cancels the timer.
 *
 * A reply's `turnEnd` is not known when it ends. It goes out `turnEnd: false` and is upserted again
 * as the turn's last reply when the turn ends, a steer comes in, or usage arrives (a later reply
 * ending changes nothing), so the rows match `rowsFromEntries` of the saved transcript.
 *
 * A saved reply stays addressable for the turn: a call of it that ends later puts the call's new
 * status and result into the reply's row, and its tool output keeps streaming.
 */
export class LiveStream {
  private readonly threadId: string;
  private readonly capabilities: Capabilities;
  private readonly emitMessage: (message: LiveStreamMessage) => void;
  private readonly schedule: Schedule;
  private readonly clock: (() => number) | undefined;
  private readonly viewOf: ViewOf | undefined;
  private readonly saved: readonly TranscriptEntry[];
  /** The position of `saved[0]`. */
  private readonly firstSavedSeq: number;
  /** Positions of the entries in `saved`, by key. */
  private readonly savedSeqs: Map<string, number>;
  private nextSeq: number;
  /** When the running turn started, by `clock`; null when unknown (no clock, or joined mid-turn). */
  private turnStartedAt: number | null = null;

  private live: LiveReply | null = null;
  /** Text streamed since the last flush, by part of the live row. */
  private readonly pendingText = new Map<number, string>();
  private readonly tails = new Map<string, ToolTail>();
  private readonly dirtyTails = new Set<string>();
  /** Call id → part index in the live row. */
  private readonly callParts = new Map<string, number>();
  private cancelTimer: (() => void) | null = null;
  /** The reply that ended last, until the next event says whether it ended its turn. */
  private lastReply: SavedReply | null = null;
  /** Call id → the saved reply of this turn that holds the call. */
  private readonly savedCalls = new Map<string, SavedReply>();
  private failureKey: string | null = null;

  constructor(options: LiveStreamOptions) {
    this.threadId = options.threadId;
    this.capabilities = options.capabilities;
    this.emitMessage = options.emit;
    this.schedule = options.schedule ?? realSchedule;
    this.clock = options.clock;
    this.viewOf = options.viewOf;
    this.nextSeq = options.nextSeq;
    this.saved = options.saved ?? [];
    this.firstSavedSeq = options.nextSeq - this.saved.length;
    this.savedSeqs = new Map(
      this.saved.map((entry, index) => [entry.key, this.firstSavedSeq + index]),
    );
    this.takeOpenCalls();
  }

  /**
   * The stream can start while a saved reply's calls run: it never saw that reply end, so it takes
   * the calls from the read. `unanswered` counts too: a call can end between the read of the
   * transcript and the check of what runs. A next turn clears them.
   */
  private takeOpenCalls(): void {
    const turnStart = this.saved.findLastIndex((entry) => entry.kind === "user") + 1;
    this.saved.slice(turnStart).forEach((entry, index) => {
      if (entry.kind !== "assistant") return;
      const reply: SavedReply = {
        entry,
        seq: this.firstSavedSeq + turnStart + index,
        turnEnd: false,
        usage: null,
      };
      for (const part of entry.parts) {
        if (part.type !== "toolCall") continue;
        if (part.status === "running" || part.status === "unanswered") {
          this.savedCalls.set(part.id, reply);
        }
      }
      // Its row went out without `turnEnd`, which it gets if the turn stops here.
      if (hasRunningCall(entry)) this.lastReply = reply;
    });
  }

  /** The position of a new entry: its saved one, or the next free one. */
  private seqOf(key: string): number {
    return this.savedSeqs.get(key) ?? this.nextSeq++;
  }

  /** The usage entry after the last reply is in `saved`, so its position is already counted. */
  private usageSaved(): boolean {
    const last = this.lastReply;
    if (!last || this.savedSeqs.get(last.entry.key) !== last.seq) return false;
    return this.saved[last.seq + 1 - this.firstSavedSeq]?.kind === "usage";
  }

  handle(event: HarnessEvent): void {
    switch (event.type) {
      case "turnStarted":
        this.removeFailure();
        this.savedCalls.clear();
        this.turnStartedAt = this.clock?.() ?? null;
        return;
      case "userMessage":
        this.finishLastReply(null);
        if (this.turnStartedAt !== null) this.turnStartedAt = this.clock?.() ?? null;
        this.rows({
          upsert: userRowsFrom({
            entry: event.entry,
            seq: this.seqOf(event.entry.key),
            capabilities: this.capabilities,
            view: this.viewOf?.(event.entry, event.requestId),
          }),
        });
        return;
      case "replyStarted":
        this.startReply(event.replyId);
        return;
      case "textDelta":
        this.addText({ replyId: event.replyId, part: event.part, delta: event.delta });
        return;
      case "thinkingDelta":
        this.addThinking(event);
        return;
      case "toolCallStarted":
        this.setCall({ replyId: event.replyId, part: event.part, call: event.call });
        return;
      case "toolCallUpdated":
        this.addOutput(event.callId, event.outputDelta);
        return;
      case "toolCallEnded":
        this.endCall(event.call);
        return;
      case "replyEnded":
        this.endReply(event.entry);
        return;
      case "retrying":
        this.retry({
          turnKey: `live:${event.turnId}`,
          attempt: event.attempt,
          error: event.error,
        });
        return;
      case "usage": {
        const counted = this.usageSaved();
        this.finishLastReply(event.usage);
        // The usage entry takes a position nobody shows (`rowsFromEntries`).
        if (!counted) this.nextSeq += 1;
        return;
      }
      case "turnEnded":
        this.endTurn(event);
        return;
      case "approvalRequested":
      case "askRequested":
      case "backgroundBusy":
      case "backgroundProgress":
      case "backgroundIdle":
      case "compactionStarted":
      case "compactionEnded":
      case "queueChanged":
      case "commandsChanged":
        // Cards, asks, background runs, commands and compactions are not rows: other features carry them.
        return;
      default: {
        const _exhaustive: never = event;
        return _exhaustive;
      }
    }
  }

  /** Sends everything gathered so far. */
  flush(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    const { live } = this;
    if (live) {
      for (const [part, append] of this.pendingText) {
        this.emitMessage({
          type: "thread.stream",
          id: this.threadId,
          key: live.key,
          part,
          append,
        });
      }
    }
    this.pendingText.clear();
    for (const callId of this.dirtyTails) this.flushTail(callId);
    this.dirtyTails.clear();
  }

  dispose(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  // ---- replies ----

  private startReply(replyId: ReplyId): void {
    this.flush();
    const previous = this.live;
    this.live = { key: liveKey(replyId), seq: this.nextSeq, replyId, parts: [] };
    this.callParts.clear();
    this.rows({
      upsert: [this.liveRow(this.live)],
      remove: previous && previous.key !== this.live.key ? [previous.key] : [],
    });
  }

  /** The live row of `replyId`, made when the harness skipped `replyStarted`. */
  private liveFor(replyId: ReplyId): LiveReply {
    const { live } = this;
    if (live && live.replyId === replyId) return live;
    this.startReply(replyId);
    const started = this.live;
    if (!started) throw new Error("LiveStream: startReply left no live row");
    return started;
  }

  private addText(args: { replyId: ReplyId; part: number; delta: string }): void {
    const live = this.liveFor(args.replyId);
    const existing = live.parts[args.part];
    if (existing === undefined) {
      if (args.part !== live.parts.length) return;
      live.parts.push({ type: "text", markdown: args.delta });
      this.upsertLive(live);
      return;
    }
    if (existing.type !== "text") return;
    live.parts[args.part] = { ...existing, markdown: existing.markdown + args.delta };
    this.stream(args.part, args.delta);
  }

  private addThinking(event: Extract<HarnessEvent, { type: "thinkingDelta" }>): void {
    const live = this.liveFor(event.replyId);
    const existing = live.parts[event.part];
    if (existing === undefined) {
      if (event.part !== live.parts.length) return;
      live.parts.push({ type: "thinking", text: event.delta, redacted: event.redacted });
      this.upsertLive(live);
      return;
    }
    if (existing.type !== "thinking") return;
    live.parts[event.part] = { ...existing, text: existing.text + event.delta };
    this.stream(event.part, event.delta);
  }

  private setCall(args: {
    replyId: ReplyId;
    part: number;
    call: Extract<AssistantPart, { type: "toolCall" }>;
  }): void {
    const live = this.liveFor(args.replyId);
    if (args.part > live.parts.length) return;
    live.parts[args.part] = args.call;
    this.callParts.set(args.call.id, args.part);
    this.upsertLive(live);
  }

  private endCall(call: Extract<AssistantPart, { type: "toolCall" }>): void {
    const { live } = this;
    const saved = this.savedCalls.get(call.id);
    if (saved && !(live && this.callParts.has(call.id))) {
      this.endSavedCall({ saved, call });
      return;
    }
    if (!live) return;
    this.flush();
    const index = this.callParts.get(call.id) ?? live.parts.length;
    live.parts[index] = call;
    this.callParts.set(call.id, index);
    this.tails.delete(call.id);
    this.upsertLive(live);
  }

  /** A call of a swapped reply ended: the reply's row goes out again with the call's result. */
  private endSavedCall(args: {
    saved: SavedReply;
    call: Extract<AssistantPart, { type: "toolCall" }>;
  }): void {
    const { saved, call } = args;
    this.flush();
    this.tails.delete(call.id);
    const index = saved.entry.parts.findIndex(
      (part) => part.type === "toolCall" && part.id === call.id,
    );
    if (index < 0) return;
    saved.entry = { ...saved.entry, parts: saved.entry.parts.with(index, call) };
    this.rows({ upsert: [this.savedRow(saved)] });
  }

  private retry(args: { turnKey: string; attempt: number; error: string }): void {
    const live = this.live ?? {
      key: args.turnKey,
      seq: this.nextSeq,
      replyId: null,
      parts: [],
    };
    this.live = live;
    live.retry = { attempt: args.attempt, error: args.error };
    this.upsertLive(live);
  }

  private endReply(entry: AssistantEntry): void {
    this.flush();
    const { live } = this;
    this.live = null;
    this.callParts.clear();
    // The tails stay: pi runs this reply's tools after it is saved.
    const saved: SavedReply = { entry, seq: this.seqOf(entry.key), turnEnd: false, usage: null };
    this.lastReply = saved;
    for (const part of entry.parts) {
      if (part.type === "toolCall") this.savedCalls.set(part.id, saved);
    }
    this.rows({ upsert: [this.savedRow(saved)], remove: live ? [live.key] : [] });
  }

  /** The last ended reply is its turn's last: upsert it with `turnEnd` and its usage. */
  private finishLastReply(usage: UsageView | null): void {
    const last = this.lastReply;
    if (!last) return;
    this.lastReply = null;
    this.rows({ upsert: [this.finalRow(last, usage)] });
  }

  private finalRow(last: SavedReply, usage: UsageView | null): AssistantRow {
    last.turnEnd = true;
    last.usage = usage;
    if (this.clock && this.turnStartedAt !== null) {
      last.durationMs = Math.max(0, this.clock() - this.turnStartedAt);
    }
    return this.savedRow(last);
  }

  private savedRow(saved: SavedReply): AssistantRow {
    return assistantRowFrom({
      entry: saved.entry,
      seq: saved.seq,
      capabilities: this.capabilities,
      turnEnd: saved.turnEnd,
      usage: saved.usage,
      ...(saved.durationMs === undefined ? {} : { durationMs: saved.durationMs }),
    });
  }

  private endTurn(event: Extract<HarnessEvent, { type: "turnEnded" }>): void {
    this.flush();
    const { live } = this;
    this.live = null;
    this.callParts.clear();
    this.tails.clear();
    const last = this.lastReply;
    this.lastReply = null;
    const upsert: TranscriptRow[] = last ? [this.finalRow(last, null)] : [];
    this.turnStartedAt = null;
    if (event.outcome.kind === "failed") {
      const key = `failure:${event.turnId}`;
      this.failureKey = key;
      upsert.push({
        kind: "failure",
        key,
        seq: this.nextSeq,
        text: failureText(event.outcome.message),
        retryable: this.capabilities.retry.on,
      });
    }
    this.rows({ upsert, remove: live ? [live.key] : [] });
  }

  private removeFailure(): void {
    if (this.failureKey === null) return;
    const key = this.failureKey;
    this.failureKey = null;
    this.rows({ remove: [key] });
  }

  // ---- sending ----

  private liveRow(live: LiveReply): LiveRow {
    return {
      kind: "live",
      key: live.key,
      seq: live.seq,
      parts: [...live.parts],
      ...(live.retry ? { retry: live.retry } : {}),
    };
  }

  /** Rule (c): the gathered deltas go out before the row changes. */
  private upsertLive(live: LiveReply): void {
    this.flush();
    this.rows({ upsert: [this.liveRow(live)] });
  }

  private rows(args: { upsert?: readonly TranscriptRow[]; remove?: readonly string[] }): void {
    const upsert = args.upsert ?? [];
    const remove = args.remove ?? [];
    if (upsert.length === 0 && remove.length === 0) return;
    this.emitMessage({
      type: "thread.rows",
      id: this.threadId,
      upsert: [...upsert],
      remove: [...remove],
    });
  }

  private stream(part: number, delta: string): void {
    this.pendingText.set(part, (this.pendingText.get(part) ?? "") + delta);
    this.arm();
  }

  private arm(): void {
    if (this.cancelTimer) return;
    this.cancelTimer = this.schedule(() => {
      this.cancelTimer = null;
      this.flush();
    }, COALESCE_MS);
  }

  // ---- tool output ----

  private addOutput(callId: string, delta: string): void {
    const tail = this.tails.get(callId) ?? { text: "", dropped: 0, sent: { text: "", dropped: 0 } };
    const lines = (tail.text + delta).split("\n");
    const excess = Math.max(0, lines.length - TOOL_TAIL_MAX_LINES);
    tail.text = lines.slice(excess).join("\n");
    tail.dropped += excess;
    this.tails.set(callId, tail);
    this.dirtyTails.add(callId);
    this.arm();
  }

  /** `replace` when what the subscribers hold is not the start of the new tail. */
  private flushTail(callId: string): void {
    const tail = this.tails.get(callId);
    if (!tail) return;
    const continues = tail.dropped === tail.sent.dropped && tail.text.startsWith(tail.sent.text);
    const append = continues ? tail.text.slice(tail.sent.text.length) : tail.text;
    if (continues && append === "") return;
    tail.sent = { text: tail.text, dropped: tail.dropped };
    this.emitMessage({
      type: "thread.toolOutput",
      id: this.threadId,
      callId,
      append,
      replace: !continues,
      droppedLines: tail.dropped,
    });
  }
}
