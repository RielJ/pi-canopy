/**
 * Run state per thread for the thread projection (spec §5.3, §12.3): whether a run is active, why
 * the last run failed, and whether the thread needs the user. It is the projection's
 * `ThreadRuntimeSource`; every transition calls `projection.runtimeChanged(threadId)`.
 *
 * Sources, all public pi-durable API:
 * - `pi.live` (`LiveDoc`, `dist/harness/live.d.ts:144-183`): `run` is present exactly while busy;
 *   `runFailure` says why the newest run ended without an answer and is removed when a run starts.
 * - Transcript entries (`dist/entries.d.ts`): a user message is placed input (`pi.user`, or the
 *   `canopy.synthesis` kind a synthesis is placed as); an `ask_user`
 *   tool result means the agent asked; a final assistant answer finishes a turn.
 * - `canopy.completions` (session doc, W6.1): a branch with an `active` entry is in its completion
 *   turn and shows `completing` while that turn's run is active (§12.3). A turn that ended without
 *   `write_summary` moves to `failed` (`threads/lifecycle/completion-watch.ts`); the runtime carries its error
 *   as `completionFailure` until Retry, Complete, or Drop.
 * - One session-wide `observeCommits` observer (`dist/types.d.ts:1040-1046`, `:1135`) carries both,
 *   as the projection does (spec §5.3): no observer per conversation.
 *
 * At boot each known thread is read once (`snapshot(LiveDoc)` and its newest entries); commits that
 * land during that read are buffered and applied after it, so none is lost.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  type CommitPublication,
  type ConversationId,
  type EntryId,
  type EntryRecord,
  type Harness,
  LiveDoc,
  type Storage,
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import { OUTSIDE_READ_REQUEST_KIND } from "@pi-canopy/shared/api/endpoints";
import { isUserAskResult } from "@pi-canopy/shared/journal/messaging";
import { isAskUserToolName } from "@pi-canopy/shared/threads/ask-user";
import {
  NODE_MESSAGE_ENTRY_KIND,
  NodeMessageEntryDataSchema,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { NeedsYouMode } from "@pi-canopy/shared/threads/run-settings";
import type { Logger } from "pino";
import { z } from "zod";
import { Completions } from "@/features/threads/thread-docs";
import {
  IDLE_RUNTIME,
  type NeedsYouCause,
  type ThreadRuntime,
  type TurnStarter,
} from "@/features/threads/lifecycle/derive-status";
import type { ThreadProjection } from "@/features/threads/views/projection";

/** The part of `ThreadRuntime` this tracker owns. */
export type RunState = Pick<ThreadRuntime, "run" | "lastRunFailure" | "needsYou" | "turnStartedBy">;

export const IDLE_RUN_STATE: RunState = {
  run: "idle",
  lastRunFailure: null,
  needsYou: null,
  turnStartedBy: null,
};

/** Ends that are the user's own doing, not failures: the status goes back to idle (FR-22). */
const NOT_A_FAILURE: ReadonlySet<string> = new Set(["aborted", "reset"]);

/** The `pi.live` fields read here. Parsed, not cast: the stored value is a `JsonObject`. */
const LiveFieldsSchema = z.object({
  run: z.unknown().optional(),
  runFailure: z.object({ reason: z.string(), detail: z.string().optional() }).optional(),
});

/** Pure: `run` and `lastRunFailure` from a `pi.live` value. */
export function runFromLive(value: unknown): Pick<RunState, "run" | "lastRunFailure"> {
  const parsed = LiveFieldsSchema.safeParse(value ?? {});
  if (!parsed.success) return { run: "idle", lastRunFailure: null };
  const { run, runFailure } = parsed.data;
  const failure =
    runFailure === undefined || NOT_A_FAILURE.has(runFailure.reason)
      ? null
      : runFailure.detail === undefined
        ? runFailure.reason
        : `${runFailure.reason}: ${runFailure.detail}`;
  return { run: run === undefined ? "idle" : "active", lastRunFailure: failure };
}

const OutsideReadKindSchema = z.object({ kind: z.literal(OUTSIDE_READ_REQUEST_KIND) });

function isOutsideReadRequest(details: unknown): boolean {
  return OutsideReadKindSchema.safeParse(details).success;
}

function isPassiveMessage(entry: Pick<EntryRecord, "kind" | "data">): boolean {
  if (entry.kind !== NODE_MESSAGE_ENTRY_KIND) return false;
  const parsed = NodeMessageEntryDataSchema.safeParse(entry.data);
  return parsed.success && parsed.data.passive === true;
}

/**
 * Pure: `needsYou` after one more transcript entry (§12.3). User input clears it, whatever kind it
 * was placed as (`pi.user`, or `canopy.synthesis` for a fork's synthesis); an `ask_user` result or
 * an outside-read request (a discuss tool asking to read a folder outside the repo) sets
 * `ask_user`; in `text` mode a final answer sets `turn_finished`. Other entries keep it, as does
 * another node's passive message: it starts no turn, so it answers nothing the user was asked.
 */
export function needsYouAfter(
  current: NeedsYouCause | null,
  entry: Pick<EntryRecord, "kind" | "model" | "data">,
  mode: NeedsYouMode,
): NeedsYouCause | null {
  const message = entry.model?.[0];
  if (message?.role === "user") return isPassiveMessage(entry) ? current : null;
  if (entry.kind === ToolResultEntry.kind) {
    if (message?.role !== "toolResult") return current;
    // A refused `ask_user` call (bad arguments) did not ask anything: the model retries.
    const asked =
      (isAskUserToolName(message.toolName) && message.isError !== true) ||
      isUserAskResult(message.toolName, message.details);
    return asked || isOutsideReadRequest(message.details) ? "ask_user" : current;
  }
  if (entry.kind === AssistantEntry.kind && mode === "text" && current === null) {
    return message?.role === "assistant" && message.stopReason === "stop"
      ? "turn_finished"
      : current;
  }
  return current;
}

/** Who started the newest turn, and whether that turn has a final answer yet. */
export type TurnTrack = { readonly by: TurnStarter | null; readonly answered: boolean };

export const NO_TURN: TurnTrack = { by: null, answered: false };

/**
 * Pure: the turn after one more transcript entry. A placed input (not a passive message) after an
 * answer starts a turn whose starter is `starter`; one placed into an open turn steers it, and any
 * input of yours makes the turn yours. A missing starter (no request id) counts as yours.
 */
export function turnAfter(
  current: TurnTrack,
  entry: Pick<EntryRecord, "kind" | "model" | "data">,
  starter: TurnStarter | undefined,
): TurnTrack {
  const message = entry.model?.[0];
  if (message?.role === "user") {
    if (isPassiveMessage(entry)) return current;
    const by = starter ?? "you";
    const fresh = current.by === null || current.answered;
    return { by: fresh || by === "you" ? by : current.by, answered: false };
  }
  if (entry.kind === AssistantEntry.kind && message?.role === "assistant") {
    return message.stopReason === "stop" ? { ...current, answered: true } : current;
  }
  return current;
}

function sameState(a: RunState, b: RunState): boolean {
  return (
    a.run === b.run &&
    a.lastRunFailure === b.lastRunFailure &&
    a.needsYou === b.needsYou &&
    a.turnStartedBy === b.turnStartedBy
  );
}

/**
 * The newest inputs and writes of a conversation from Storage, by entry: the request id each was
 * sent under. Reads as many as the boot reads entries, which covers every input among them.
 */
export async function recentRequestIds(
  storage: Pick<Storage, "scanSubmissions">,
  conversationId: ConversationId,
  context: Context,
): Promise<Map<EntryId, string | undefined>> {
  const page = await storage.scanSubmissions(
    { conversationId, order: "descending" },
    BOOT_ENTRIES,
    undefined,
    context,
  );
  const out = new Map<EntryId, string | undefined>();
  for (const record of page.items) {
    if (record.type !== "continue" && record.entry !== undefined)
      out.set(record.entry, record.requestId);
  }
  return out;
}

/** Each placed input's or write's entry in one publication, with the request id it was sent under. */
function requestIdsByEntry(publication: CommitPublication): Map<EntryId, string | undefined> {
  const out = new Map<EntryId, string | undefined>();
  for (const change of publication.changes) {
    if (change.type !== "submission") continue;
    const { value } = change;
    if (value.type === "continue" || value.entry === undefined) continue;
    out.set(value.entry, value.requestId);
  }
  return out;
}

export type RunTracker = {
  /** Resolves once every thread known at start was read. */
  ready(): Promise<void>;
  /** The projection's runtime source. */
  runtime(threadId: string): ThreadRuntime;
  /** Thread ids whose run is active now. */
  activeRuns(): string[];
  stop(): void;
};

/** Entries read per thread at boot to find its Needs-you state. */
const BOOT_ENTRIES = 100;

type Pending = {
  readonly entries: { readonly entry: EntryRecord; readonly requestId: string | undefined }[];
  /** The newest `pi.live` value seen while booting, per conversation. */
  readonly live: Map<string, unknown>;
  /** The newest `canopy.completions` value seen while booting. */
  completions?: unknown;
};

const CompletionsValueSchema = z.object({
  active: z.record(z.string(), z.string()),
  failed: z.record(z.string(), z.object({ error: z.string() })).optional(),
});

/** Pure: the thread ids in their completion turn, from a `canopy.completions` value. */
export function completingFrom(value: unknown): Set<string> {
  const parsed = CompletionsValueSchema.safeParse(value);
  return new Set(parsed.success ? Object.keys(parsed.data.active) : []);
}

/** Pure: thread id → why its completion turn failed, from a `canopy.completions` value. */
export function completionFailuresFrom(value: unknown): Map<string, string> {
  const parsed = CompletionsValueSchema.safeParse(value);
  const failed = parsed.success ? (parsed.data.failed ?? {}) : {};
  return new Map(Object.entries(failed).map(([id, failure]) => [id, failure.error]));
}

export function createRunTracker({
  harness,
  projection,
  needsYouMode,
  runEnded,
  turnStarter,
  bootRequestIds,
  log,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  /** A thread's effective Needs-you mode (§12.3), resolved global → root → thread. */
  needsYouMode: (threadId: string) => NeedsYouMode;
  /**
   * A run this process saw active went idle (finished, failed, or aborted). Called after the
   * projection heard of it. A run that ended while the server was down calls nothing.
   */
  runEnded?: (threadId: string) => void;
  /**
   * Who sent an input, from its request id: `node` for a server or node wake, else `you`. Without
   * it every turn counts as yours.
   */
  turnStarter?: (requestId: string | undefined) => TurnStarter;
  /**
   * At boot, the request id of each recent input or write of a conversation, by its entry, so a
   * restart keeps who started the newest turn. Without it every turn read at boot counts as yours.
   */
  bootRequestIds?: (
    conversationId: ConversationId,
  ) => Promise<ReadonlyMap<EntryId, string | undefined>>;
  log: Logger;
  context: Context;
}): RunTracker {
  const states = new Map<string, RunState>();
  /** Newest entry folded per conversation, so a buffered entry is applied once. */
  const lastEntry = new Map<string, number>();
  const turns = new Map<string, TurnTrack>();
  const starterOf = (requestIds: ReadonlyMap<EntryId, string | undefined>, entry: EntryRecord) =>
    requestIds.has(entry.id) ? turnStarter?.(requestIds.get(entry.id)) : undefined;
  let pending: Pending | undefined = { entries: [], live: new Map() };
  const liveKind = LiveDoc.definition.kind;
  const completionsKind = Completions.definition.kind;
  let completing = new Set<string>();
  let completionFailures = new Map<string, string>();

  function applyCompletions(value: unknown): void {
    const next = completingFrom(value);
    const nextFailures = completionFailuresFrom(value);
    const before = completing;
    const failuresBefore = completionFailures;
    completing = next;
    completionFailures = nextFailures;
    for (const id of new Set([
      ...before,
      ...next,
      ...failuresBefore.keys(),
      ...nextFailures.keys(),
    ])) {
      if (before.has(id) !== next.has(id) || failuresBefore.get(id) !== nextFailures.get(id)) {
        projection.runtimeChanged(id);
      }
    }
  }

  function set(key: string, next: RunState): void {
    const before = states.get(key) ?? IDLE_RUN_STATE;
    if (sameState(before, next)) return;
    states.set(key, next);
    projection.runtimeChanged(key);
    if (before.run === "active" && next.run === "idle") runEnded?.(key);
  }

  function applyLive(key: string, value: unknown): void {
    set(key, { ...(states.get(key) ?? IDLE_RUN_STATE), ...runFromLive(value) });
  }

  function applyEntry(entry: EntryRecord, requestId: string | undefined): void {
    const key = String(entry.conversationId);
    const seen = lastEntry.get(key);
    if (seen !== undefined && entry.id <= seen) return;
    lastEntry.set(key, entry.id);
    const before = states.get(key) ?? IDLE_RUN_STATE;
    const turn = turnAfter(turns.get(key) ?? NO_TURN, entry, turnStarter?.(requestId));
    turns.set(key, turn);
    set(key, {
      ...before,
      needsYou: needsYouAfter(before.needsYou, entry, needsYouMode(key)),
      turnStartedBy: turn.by,
    });
  }

  function advance(publication: CommitPublication): void {
    // pi-durable places an input's entry and its submission in one commit.
    const requestIds = requestIdsByEntry(publication);
    for (const change of publication.changes) {
      if (change.type === "entry") {
        const requestId = requestIds.get(change.value.id);
        if (pending === undefined) applyEntry(change.value, requestId);
        else pending.entries.push({ entry: change.value, requestId });
      } else if (
        change.type === "document" &&
        change.kind === "change" &&
        change.record.kind === liveKind &&
        change.conversationId !== undefined
      ) {
        const key = String(change.conversationId);
        if (pending === undefined) applyLive(key, change.value);
        else pending.live.set(key, change.value);
      } else if (change.type === "document" && change.record.kind === completionsKind) {
        const value = change.kind === "change" ? change.value : undefined;
        if (pending === undefined) applyCompletions(value);
        else pending.completions = value;
      }
    }
  }

  const observation = harness.observeCommits({
    advance: (publication) => {
      try {
        advance(publication);
      } catch (err) {
        log.error({ err }, "run tracker failed on a commit");
      }
    },
    end: () => undefined,
  });

  async function loadThread(conversationId: ConversationId): Promise<void> {
    const key = String(conversationId);
    const conversation = await harness.conversation(conversationId, context);
    if (conversation === undefined) return;
    const live = await harness.snapshot(LiveDoc, conversationId, context);
    const page = await conversation.entries(
      { order: "descending" },
      BOOT_ENTRIES,
      undefined,
      context,
    );
    const requestIds = (await bootRequestIds?.(conversationId)) ?? new Map();
    const mode = needsYouMode(key);
    let needsYou: NeedsYouCause | null = null;
    let turn = NO_TURN;
    for (const entry of [...page.items].reverse()) {
      needsYou = needsYouAfter(needsYou, entry, mode);
      turn = turnAfter(turn, entry, starterOf(requestIds, entry));
    }
    const newest = page.items[0];
    if (newest !== undefined) lastEntry.set(key, newest.id);
    turns.set(key, turn);
    set(key, { ...runFromLive(live), needsYou, turnStartedBy: turn.by });
  }

  const booted = (async () => {
    await projection.ready();
    try {
      applyCompletions(await harness.snapshot(Completions, context));
    } catch (err) {
      log.error({ err }, "run tracker could not read the completions");
    }
    for (const thread of projection.threads()) {
      if (thread.doc.deletedAt !== undefined) continue;
      try {
        await loadThread(thread.conversationId);
      } catch (err) {
        log.error({ err, threadId: thread.id }, "run tracker could not read a thread");
      }
    }
    const buffered = pending;
    pending = undefined;
    if (buffered === undefined) return;
    for (const { entry, requestId } of buffered.entries) applyEntry(entry, requestId);
    // Observed publications arrive in commit order, so the newest one seen is the current value.
    for (const [key, value] of buffered.live) applyLive(key, value);
    if ("completions" in buffered) applyCompletions(buffered.completions);
  })();
  booted.catch((err: unknown) => log.error({ err }, "run tracker boot failed"));

  return {
    ready: () => booted,
    runtime(threadId) {
      const state = states.get(threadId) ?? IDLE_RUN_STATE;
      return {
        ...IDLE_RUNTIME,
        ...state,
        completing: state.run === "active" && completing.has(threadId),
        completionFailure: completionFailures.get(threadId) ?? null,
      };
    },
    activeRuns() {
      return [...states].flatMap(([key, state]) => (state.run === "active" ? [key] : []));
    },
    stop() {
      observation.detach();
    },
  };
}
