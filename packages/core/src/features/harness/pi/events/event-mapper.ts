/**
 * pi session events → port events (HP-2), for one session. The host forwards pi's
 * `AgentSessionEvent`s plus its own `canopy_entries` (each entry pi appended). The mapper keeps a
 * copy of the session's entries, so the entries `userMessage` and `replyEnded` carry are the saved
 * ones `transcript()` reads, built by the same `transcriptFromEntries`.
 *
 * pi emits `message_end` before it appends the message (the host's `entry-tail.ts`), so a reply's
 * `replyEnded` waits for the `canopy_entries` that carries it, and every event after it waits too:
 * the port's order holds.
 *
 * Turns: `begin` opens one (from `deliver`). A user entry that answers a pending follow-up ends the
 * running turn and opens the follow-up's; a steer joins the running turn. `agent_settled` ends it.
 */
import { randomUUID } from "node:crypto";
import {
  CANOPY_ENTRIES_EVENT,
  CanopyEntriesEvent,
  type OrdinalEntry,
} from "@pi-canopy/host/protocol/session-entries";
import type { PiEvent } from "@pi-canopy/host/protocol/messages";
import { z } from "zod";
import type { HarnessEvent, TurnOutcome } from "../../port/events";
import {
  ReplyIdSchema,
  type ReplyId,
  type RequestId,
  RequestIdSchema,
  type SessionId,
  type TurnId,
  TurnIdSchema,
} from "../../port/ids";
import type { TranscriptEntry } from "../../port/transcript";
import { liveToolOutcome, transcriptFromEntries } from "../transcript/pi-transcript";
import { toolCallView } from "../transcript/tool-calls";

/** A delivery pi has not turned into a user entry yet. */
export interface PendingDelivery {
  readonly requestId: RequestId;
  readonly text: string;
  readonly whenBusy: "start" | "steer" | "followUp";
}

export interface EventMapperOptions {
  readonly sessionId: () => SessionId;
  readonly cwd: string;
  /** The session's entries already saved when the host session opened. */
  readonly entries: readonly OrdinalEntry[];
  readonly emit: (event: HarnessEvent) => void;
  /** A turn began or ended here (a follow-up, `agent_settled`), so the harness's state follows. */
  readonly onTurn: (
    turn: { readonly turnId: TurnId; readonly requestId: RequestId } | undefined,
  ) => void;
  /** pi began or ended a compaction, one it was asked for or its own. */
  readonly onCompaction?: (change: "started" | "ended") => void;
  /** Canopy is stopping the run, so its `aborted` end is that stop. */
  readonly isStopping: () => boolean;
  readonly warn: (fields: Record<string, unknown>, message: string) => void;
}

const Args = z.record(z.string(), z.unknown()).catch({});
const Block = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  redacted: z.boolean().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  arguments: Args.optional(),
});
const Message = z.looseObject({
  role: z.string(),
  content: z.union([z.string(), z.array(Block.catch({ type: "unknown" }))]).optional(),
  stopReason: z.string().optional(),
  errorMessage: z.string().optional(),
});
const AssistantUpdate = z.looseObject({
  type: z.string(),
  contentIndex: z.number().int().nonnegative().optional(),
  delta: z.string().optional(),
  partial: z.looseObject({ content: z.array(Block.catch({ type: "unknown" })) }).optional(),
  toolCall: Block.optional(),
});
const PiSessionEvent = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("message_start"), message: Message }),
  z.looseObject({
    type: z.literal("message_update"),
    message: Message,
    assistantMessageEvent: AssistantUpdate,
  }),
  z.looseObject({ type: z.literal("message_end"), message: Message }),
  z.looseObject({
    type: z.literal("tool_execution_start"),
    toolCallId: z.string(),
    toolName: z.string(),
    args: z.unknown(),
  }),
  z.looseObject({
    type: z.literal("tool_execution_update"),
    toolCallId: z.string(),
    partialResult: z.unknown(),
  }),
  z.looseObject({
    type: z.literal("tool_execution_end"),
    toolCallId: z.string(),
    toolName: z.string(),
    result: z.unknown(),
    isError: z.boolean(),
  }),
  z.looseObject({
    type: z.literal("auto_retry_start"),
    attempt: z.number().int().positive(),
    errorMessage: z.string(),
  }),
  z.looseObject({ type: z.literal("agent_start") }),
  z.looseObject({ type: z.literal("agent_settled"), aborted: z.boolean().optional() }),
  z.looseObject({ type: z.literal("compaction_start") }),
  z.looseObject({ type: z.literal("compaction_end") }),
]);
type PiSessionEvent = z.infer<typeof PiSessionEvent>;

interface Turn {
  readonly turnId: TurnId;
  readonly requestId: RequestId;
}

interface StartingTurn extends Turn {
  readonly text: string;
}

interface Reply {
  readonly replyId: ReplyId;
  /** Parts that got an event, by pi content index. */
  readonly parts: Set<number>;
}

interface LiveCall {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  /** The output text last seen, for `toolCallUpdated` deltas. */
  output: string;
}

export class PiEventMapper {
  private readonly entries: OrdinalEntry[];
  private turn: Turn | undefined;
  /** pi started a run in the turn. A slash command's turn can end without one. */
  private hasRun = false;
  /** The turn was running when this server started. */
  private isAdopted = false;
  /** pi aborted the run and canopy did not ask for it. The turn stays open until it is known why. */
  private isCut = false;
  /** A slash command pi has, which has no turn yet. */
  private command: StartingTurn | undefined;
  private reply: Reply | undefined;
  /** The reply whose saved entry has not arrived; events after it wait in `queue`. */
  private unsaved: ReplyId | undefined;
  private readonly queue: PiSessionEvent[] = [];
  /** The last saved reply's key, until its run's usage went out (or the run had none). */
  private usageDue: string | undefined;
  private lastFailure: string | undefined;
  private readonly calls = new Map<string, LiveCall>();
  private readonly pending: PendingDelivery[] = [];

  constructor(private readonly options: EventMapperOptions) {
    this.entries = [...options.entries];
  }

  get turnId(): TurnId | undefined {
    return this.turn?.turnId;
  }

  /** A delivery that starts a turn: `turnStarted` goes out now, before any of its events. */
  begin(args: StartingTurn): void {
    this.pending.push({ requestId: args.requestId, text: args.text, whenBusy: "start" });
    this.open({ turnId: args.turnId, requestId: args.requestId });
  }

  /**
   * A delivery that may be a slash command. Many start no run, so its turn opens only when pi starts
   * one or at `openCommand`.
   */
  beginCommand(command: StartingTurn): void {
    this.command = command;
  }

  /** Opens the waiting command's turn: it asks something, takes long, or was a plain message. */
  openCommand(): void {
    const { command } = this;
    this.command = undefined;
    if (command !== undefined && this.turn === undefined) this.begin(command);
  }

  /** An extension took the delivery: no user entry comes, and its turn ends unless a run goes on. */
  handled(args: { readonly requestId: RequestId; readonly isStopped: boolean }): void {
    const { requestId } = args;
    this.forget(requestId);
    if (this.turn?.requestId !== requestId || this.hasRun) return;
    this.close(args.isStopped ? { kind: "aborted" } : { kind: "completed" });
  }

  /** The delivery is over without a user entry. */
  forget(requestId: RequestId): void {
    if (this.command?.requestId === requestId) this.command = undefined;
    const at = this.pending.findIndex((delivery) => delivery.requestId === requestId);
    if (at !== -1) this.pending.splice(at, 1);
  }

  /**
   * The host says nothing runs. Only a turn from before this server can still be open then: the
   * answer that ends a slash command's turn went to the server that sent it.
   */
  hostIdle(args: { readonly isStopped: boolean }): void {
    if (!this.isAdopted) return;
    this.close(args.isStopped ? { kind: "aborted" } : { kind: "completed" });
  }

  /**
   * The session is still open on its host, so a run that was cut did not end with the host: a host
   * that stops aborts its runs too, but then only says `closed` and goes away.
   */
  hostAlive(): void {
    if (!this.isCut) return;
    this.close({
      kind: "failed",
      message:
        "The agent was stopped before it finished, by its step limit or an extension. " +
        "Send a message to let it go on.",
      cut: "limit",
    });
  }

  /** The host went away, and the running turn with it. */
  hostLost(message: string): void {
    this.close({ kind: "failed", message, cut: "process" });
  }

  /** A steer or follow-up pi accepted; its user entry comes later. */
  expect(delivery: PendingDelivery): void {
    this.pending.push(delivery);
  }

  /**
   * Takes over a run that was already going (a reattach). `turnStarted` went out before; the
   * listeners of this harness see the rest of the turn. The last saved reply's calls without a
   * result started before too, so they are taken from the file.
   */
  adopt(turn: Turn): void {
    this.turn = turn;
    this.isAdopted = true;
    const last = this.transcript().findLast((entry) => entry.kind !== "usage");
    if (last?.kind !== "assistant") return;
    for (const part of last.parts) {
      if (part.type !== "toolCall" || part.status !== "unanswered") continue;
      this.calls.set(part.id, { name: part.name, args: part.args, output: "" });
    }
  }

  /** The call was asked for in this turn and has not ended. */
  isRunning(callId: string): boolean {
    return this.calls.has(callId);
  }

  private transcript(): TranscriptEntry[] {
    return transcriptFromEntries({
      entries: this.entries,
      cwd: this.options.cwd,
      isRunning: (callId) => this.isRunning(callId),
    });
  }

  /** The turn `begin` opened never reached pi: end it failed. */
  failStart(message: string): void {
    this.close({ kind: "failed", message });
  }

  handle(raw: PiEvent): void {
    if (raw.type === CANOPY_ENTRIES_EVENT) {
      const parsed = CanopyEntriesEvent.safeParse(raw);
      if (parsed.success) this.saved(parsed.data);
      return;
    }
    const parsed = PiSessionEvent.safeParse(raw);
    if (!parsed.success) return;
    if (this.unsaved !== undefined) {
      if (parsed.data.type === "agent_settled") {
        // pi ended without saving the reply: let the turn end rather than wait forever.
        this.options.warn({ replyId: this.unsaved }, "pi reply ended unsaved");
        this.unsaved = undefined;
        this.drain();
      } else {
        this.queue.push(parsed.data);
        return;
      }
    }
    this.apply(parsed.data);
  }

  private drain(): void {
    while (this.unsaved === undefined) {
      const next = this.queue.shift();
      if (next === undefined) return;
      this.apply(next);
    }
  }

  private apply(event: PiSessionEvent): void {
    switch (event.type) {
      case "message_start":
        if (event.message.role === "assistant") this.startReply();
        return;
      case "message_update":
        this.update(event.assistantMessageEvent);
        return;
      case "message_end":
        if (event.message.role !== "assistant") return;
        this.endReply(event.message);
        return;
      case "tool_execution_start":
        if (!this.calls.has(event.toolCallId)) {
          this.calls.set(event.toolCallId, {
            name: event.toolName,
            args: Args.parse(event.args),
            output: "",
          });
        }
        return;
      case "tool_execution_update":
        this.toolOutput(event.toolCallId, event.partialResult);
        return;
      case "tool_execution_end":
        this.endCall(event);
        return;
      case "auto_retry_start": {
        const { turn } = this;
        if (turn === undefined) return;
        this.options.emit({
          type: "retrying",
          sessionId: this.options.sessionId(),
          turnId: turn.turnId,
          attempt: event.attempt,
          error: event.errorMessage,
        });
        return;
      }
      case "agent_start":
        this.startRun();
        return;
      case "agent_settled":
        this.settled(event.aborted === true);
        return;
      case "compaction_start":
        this.options.onCompaction?.("started");
        return;
      case "compaction_end":
        this.options.onCompaction?.("ended");
        return;
      default: {
        const _exhaustive: never = event;
        return _exhaustive;
      }
    }
  }

  // ---- replies ----

  private startReply(): void {
    const turn = this.turn;
    if (turn === undefined) return;
    const replyId = ReplyIdSchema.parse(`reply-${randomUUID()}`);
    this.reply = { replyId, parts: new Set() };
    this.options.emit({
      type: "replyStarted",
      sessionId: this.options.sessionId(),
      turnId: turn.turnId,
      replyId,
    });
  }

  private update(update: z.infer<typeof AssistantUpdate>): void {
    const { turn, reply } = this;
    const part = update.contentIndex;
    if (turn === undefined || reply === undefined || part === undefined) return;
    const block = update.partial?.content[part];
    const base = {
      sessionId: this.options.sessionId(),
      turnId: turn.turnId,
      replyId: reply.replyId,
    };
    switch (update.type) {
      case "text_delta":
        reply.parts.add(part);
        this.options.emit({ ...base, type: "textDelta", part, delta: update.delta ?? "" });
        return;
      case "text_end":
        // An empty block still takes its index, so the next part's index stays dense.
        if (reply.parts.has(part)) return;
        reply.parts.add(part);
        this.options.emit({ ...base, type: "textDelta", part, delta: "" });
        return;
      case "thinking_start":
        // Redacted thinking arrives whole; it has no deltas.
        if (block?.redacted !== true) return;
        reply.parts.add(part);
        this.options.emit({
          ...base,
          type: "thinkingDelta",
          part,
          delta: block.thinking ?? "",
          redacted: true,
        });
        return;
      case "thinking_delta":
        reply.parts.add(part);
        this.options.emit({
          ...base,
          type: "thinkingDelta",
          part,
          delta: update.delta ?? "",
          redacted: block?.redacted === true,
        });
        return;
      case "thinking_end":
        if (reply.parts.has(part)) return;
        reply.parts.add(part);
        this.options.emit({
          ...base,
          type: "thinkingDelta",
          part,
          delta: "",
          redacted: block?.redacted === true,
        });
        return;
      case "toolcall_end": {
        // The arguments are complete here, so kind and paths are known.
        const call = update.toolCall ?? block;
        if (call?.id === undefined || call.name === undefined) return;
        const args = call.arguments ?? {};
        this.calls.set(call.id, { name: call.name, args, output: "" });
        reply.parts.add(part);
        this.options.emit({
          ...base,
          type: "toolCallStarted",
          part,
          call: toolCallView({
            id: call.id,
            name: call.name,
            args,
            cwd: this.options.cwd,
            pending: "running",
          }),
        });
        return;
      }
      default:
        return;
    }
  }

  private endReply(message: z.infer<typeof Message>): void {
    const { reply } = this;
    this.lastFailure =
      message.stopReason === "error" ? (message.errorMessage ?? "pi reported an error") : undefined;
    if (reply === undefined) return;
    this.unsaved = reply.replyId;
  }

  private toolOutput(callId: string, partialResult: unknown): void {
    const { turn } = this;
    const call = this.calls.get(callId);
    if (turn === undefined || call === undefined) return;
    const text = liveToolOutcome({ result: partialResult, isError: false }).text;
    const delta = appended(call.output, text);
    call.output = text;
    if (delta === "") return;
    this.options.emit({
      type: "toolCallUpdated",
      sessionId: this.options.sessionId(),
      turnId: turn.turnId,
      callId,
      outputDelta: delta,
    });
  }

  private endCall(event: Extract<PiSessionEvent, { type: "tool_execution_end" }>): void {
    const { turn } = this;
    const call = this.calls.get(event.toolCallId);
    this.calls.delete(event.toolCallId);
    if (turn === undefined) return;
    this.options.emit({
      type: "toolCallEnded",
      sessionId: this.options.sessionId(),
      turnId: turn.turnId,
      call: toolCallView({
        id: event.toolCallId,
        name: call?.name ?? event.toolName,
        args: call?.args ?? {},
        cwd: this.options.cwd,
        outcome: liveToolOutcome({ result: event.result, isError: event.isError }),
        pending: "running",
      }),
    });
  }

  // ---- saved entries ----

  private saved(event: CanopyEntriesEvent): void {
    const fresh: OrdinalEntry[] = event.entries.map((entry, index) => ({
      ordinal: event.first + index,
      entry,
    }));
    const known = this.entries.at(-1)?.ordinal ?? 0;
    if (event.first > known + 1) {
      this.options.warn({ known, first: event.first }, "pi entries skipped some ordinals");
    }
    const added = fresh.filter((entry) => entry.ordinal > known);
    if (added.length === 0) return;
    this.entries.push(...added);
    const transcript = this.transcript();
    // The same rule as `transcriptFromEntries`: tool results stay in a run of replies, any other
    // entry closes it, and the closed run's usage goes out then.
    for (const { entry } of added) {
      const message = entry.type === "message" ? Message.safeParse(entry["message"]) : undefined;
      const role = message?.success === true ? message.data.role : undefined;
      if (role === "assistant") {
        this.replySaved(entry.id, transcript);
        continue;
      }
      if (role === "toolResult") continue;
      this.sendUsage(transcript);
      if (role === "user" && message?.success === true) {
        this.userEntry(entry.id, message.data, transcript);
      }
    }
    this.drain();
  }

  private replySaved(id: string, transcript: readonly TranscriptEntry[]): void {
    const replyId = this.unsaved;
    const { turn } = this;
    if (replyId === undefined || turn === undefined) return;
    this.unsaved = undefined;
    this.reply = undefined;
    const entry = transcript.find((candidate) => candidate.key === id);
    if (entry?.kind !== "assistant") {
      this.options.warn({ id }, "saved pi reply is not on the active branch");
      return;
    }
    this.usageDue = id;
    this.options.emit({
      type: "replyEnded",
      sessionId: this.options.sessionId(),
      turnId: turn.turnId,
      replyId,
      entry,
    });
  }

  private userEntry(
    id: string,
    message: z.infer<typeof Message>,
    transcript: readonly TranscriptEntry[],
  ): void {
    const entry = transcript.find((candidate) => candidate.key === id);
    if (entry?.kind !== "user") return;
    const delivery = this.takeDelivery(textOf(message));
    if (delivery?.whenBusy === "followUp" && this.turn !== undefined) {
      this.close({ kind: "completed" });
    }
    if (this.turn === undefined) {
      const requestId = delivery?.requestId;
      if (requestId === undefined) return;
      this.open({ turnId: TurnIdSchema.parse(`turn-${randomUUID()}`), requestId });
    }
    const { turn } = this;
    if (turn === undefined) return;
    this.options.emit({
      type: "userMessage",
      sessionId: this.options.sessionId(),
      turnId: turn.turnId,
      requestId: delivery?.requestId ?? turn.requestId,
      parts: entry.parts,
      entry,
    });
  }

  /** The pending delivery this text answers: the first with equal text, else the oldest. */
  private takeDelivery(text: string): PendingDelivery | undefined {
    const index = this.pending.findIndex((delivery) => delivery.text === text);
    const at = index === -1 ? 0 : index;
    const [taken] = this.pending.splice(at, 1);
    return taken;
  }

  /** The usage entry of the run the last saved reply closed, if pi reported any. */
  private sendUsage(transcript?: readonly TranscriptEntry[]): void {
    const due = this.usageDue;
    const { turn } = this;
    this.usageDue = undefined;
    if (due === undefined || turn === undefined) return;
    const entries = transcript ?? this.transcript();
    const usage = entries.find((entry) => entry.key === `${due}:usage`);
    if (usage?.kind !== "usage") return;
    this.options.emit({
      type: "usage",
      sessionId: this.options.sessionId(),
      turnId: turn.turnId,
      usage: usage.usage,
    });
  }

  // ---- turns ----

  /** pi starts a run, whoever asked for it: a delivery, a slash command or an extension. */
  private startRun(): void {
    this.hostAlive();
    this.openCommand();
    if (this.turn === undefined) {
      this.open({
        turnId: TurnIdSchema.parse(`turn-${randomUUID()}`),
        requestId: RequestIdSchema.parse(`run-${randomUUID()}`),
      });
    }
    this.hasRun = true;
  }

  private open(turn: Turn): void {
    this.turn = turn;
    this.hasRun = false;
    this.isAdopted = false;
    this.isCut = false;
    this.lastFailure = undefined;
    this.options.onTurn(turn);
    this.options.emit({
      type: "turnStarted",
      sessionId: this.options.sessionId(),
      turnId: turn.turnId,
      requestId: turn.requestId,
    });
  }

  private settled(aborted: boolean): void {
    this.sendUsage();
    if (this.turn === undefined) return;
    if (aborted && !this.options.isStopping()) {
      this.isCut = true;
      return;
    }
    const failure = this.lastFailure;
    this.close(
      aborted
        ? { kind: "aborted" }
        : failure === undefined
          ? { kind: "completed" }
          : { kind: "failed", message: failure },
    );
  }

  private close(outcome: TurnOutcome): void {
    const { turn } = this;
    if (turn === undefined) return;
    this.turn = undefined;
    this.isAdopted = false;
    this.isCut = false;
    this.reply = undefined;
    this.calls.clear();
    this.options.onTurn(undefined);
    this.options.emit({
      type: "turnEnded",
      sessionId: this.options.sessionId(),
      turnId: turn.turnId,
      outcome,
    });
  }
}

function textOf(message: z.infer<typeof Message>): string {
  const { content } = message;
  if (content === undefined) return "";
  if (typeof content === "string") return content;
  return content
    .flatMap((block) => (block.type === "text" && block.text !== undefined ? [block.text] : []))
    .join("\n");
}

/**
 * What `next` adds to `previous`. pi's bash sends a sliding tail once its output passes the
 * limit: then the part after the longest overlap of `previous`'s end with `next`'s start, by line.
 */
export function appended(previous: string, next: string): string {
  if (next.startsWith(previous)) return next.slice(previous.length);
  let at = previous.indexOf("\n");
  while (at !== -1) {
    const tail = previous.slice(at + 1);
    if (next.startsWith(tail)) return next.slice(tail.length);
    at = previous.indexOf("\n", at + 1);
  }
  return next;
}
