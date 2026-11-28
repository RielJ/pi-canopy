/**
 * The in-memory thread projection (spec §5.3): every `canopy.threads` row, plus per-thread message
 * counts and last activity, with status from `deriveStatus`. Durable stays the source of truth; this
 * is a read model rebuilt at every start.
 *
 * How it stays current, all through public Pi Durable API:
 * - Start: `Session.observeCommits` attaches first (`pi-durable/dist/types.d.ts:1135`), then
 *   `Tx.scanConversations` pages every conversation (`dist/types.d.ts:947`) and each one is tracked.
 * - Track one conversation: `Session.observeDoc(ThreadDocs, key, observer)`
 *   (`dist/types.d.ts:1121`) returns the row and attaches atomically, so no change is missed between
 *   the read and the attach; `undefined` means the conversation is not a thread. Then
 *   `Conversation.entries` (`dist/harness/types.d.ts:900`) counts its messages once.
 * - Later row changes arrive through that `observeDoc` observer; a retirement (`retired` with no
 *   ops, `@earendil-works/chord/dist/watch.d.ts:34`) removes the thread.
 * - Each thread's model is the `pi.agent` document's `model` (`AgentDoc`,
 *   `dist/harness/agent.d.ts:9`), read once with `Session.snapshot` when tracking starts; later
 *   `pi.agent` changes arrive through the commit observer as document changes.
 * - New conversations and new entries arrive through the commit observer: a `conversation` write
 *   starts tracking, an `entry` write (`TableCommitChange`, `dist/types.d.ts:922`) updates the
 *   counts. Ids are numbers minted in increasing order (`Storage.mintId`, `dist/types.d.ts:1196`),
 *   so an entry the scan already counted is skipped by id.
 *
 * One commit observer replaces a per-thread `observeConversation` view mount: a view holds only a
 * window of entries, and a mount per thread would keep every thread's live documents in memory.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  AgentDoc,
  type CommitPublication,
  type ConversationId,
  type Cursor,
  type EntryRecord,
  type Harness,
  type ModelRef,
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import {
  PROPOSE_COMPLETE_TOOL_NAME,
  type ProposeCompleteResult,
  ProposeCompleteResultSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import {
  type ForkGroup,
  type ForksDoc,
  ForksDocSchema,
} from "@pi-canopy/shared/threads/fork-group";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import type { Logger } from "pino";
import { z } from "zod";
import {
  deriveStatus,
  IDLE_RUNTIME,
  type ThreadGraph,
  type ThreadRuntime,
} from "../lifecycle/derive-status";
import { descendantProgress, groupProgress, openGroup } from "../forks/fork-groups";
import { ForksDocs, type StoredThreadDoc, StoredThreadDocSchema, ThreadDocs } from "../thread-docs";

/** One thread as the projection holds it. Immutable: a change replaces the object. */
export type ProjectedThread = {
  /** Thread id: the conversation id as a decimal string, also the `canopy.threads` key. */
  readonly id: string;
  readonly conversationId: ConversationId;
  /** The row, with the server-only `taskId` (tracker FR-T3). */
  readonly doc: StoredThreadDoc;
  /** User and assistant messages visible in the conversation (a fork counts inherited ones). */
  readonly messageCount: number;
  /** Newest message timestamp, or the row's `createdAt` when it has none (epoch ms). */
  readonly lastActivityAt: number;
  /** The conversation's `pi.agent` model; undefined when it follows the host default. */
  readonly model: ModelRef | undefined;
  /**
   * The newest successful `propose_complete` result (FR-I11), the same one `pendingCompletion`
   * finds. Kept for every thread; the views show it only on an active driver.
   */
  readonly proposedCompletion?: ProposeCompleteResult | undefined;
};

/** What changed. Listeners read the new state (status included) through the projection. */
export type ProjectionChange =
  | { readonly kind: "upsert"; readonly threadId: string }
  | { readonly kind: "remove"; readonly threadId: string };

export type ProjectionListener = (change: ProjectionChange) => void;

/** M1.6 seam: run state per thread. The default reports every thread idle (`IDLE_RUNTIME`). */
export type ThreadRuntimeSource = (threadId: string) => ThreadRuntime;

/** A fork group and the parent thread it belongs to. */
export type LocatedForkGroup = { readonly parentId: string; readonly group: ForkGroup };

export type ThreadProjection = {
  /** Resolves once the startup scan is done; rejects if it failed. */
  ready(): Promise<void>;
  /** A thread by id, deleted ones included. */
  thread(id: string): ProjectedThread | undefined;
  /** Every thread, deleted ones included, in no particular order. */
  threads(): readonly ProjectedThread[];
  /** `deriveStatus` over the current projection and runtime. Undefined for an unknown id. */
  status(id: string): ThreadStatus | undefined;
  /** The thread's run state from the installed runtime source ({@link IDLE_RUNTIME} by default). */
  runtime(id: string): ThreadRuntime;
  /** Called synchronously after each change. Returns the unsubscribe function. */
  subscribe(listener: ProjectionListener): () => void;
  /**
   * Install the run-state source (M1.6). `loaded` resolves once the source has read every thread's
   * state; omitted, the source is complete as installed.
   */
  setRuntimeSource(source: ThreadRuntimeSource, loaded?: () => Promise<void>): void;
  /**
   * Resolves after `ready()`, once a runtime source is installed and loaded. Before that every
   * thread reads {@link IDLE_RUNTIME}, so a decision about who waits on whom must wait for this.
   */
  runtimeReady(): Promise<void>;
  /** The thread's fork groups (`canopy.forks`) in creation order; empty when it has none. */
  forkGroups(threadId: string): readonly ForkGroup[];
  /** A fork group by id, with its parent. */
  forkGroup(groupId: string): LocatedForkGroup | undefined;
  /** Tell listeners that a thread's runtime changed, so its status may have. */
  runtimeChanged(threadId: string): void;
  /** Track a conversation now, e.g. right after creating it. Idempotent. */
  track(conversationId: ConversationId): Promise<void>;
  /** Detach every observer. */
  stop(): void;
};

type MessageStats = {
  readonly messageCount: number;
  readonly lastMessageAt: number | undefined;
  /** Newest entry counted; later entries are counted once. */
  readonly lastEntryId: number | undefined;
  readonly proposedCompletion: ProposeCompleteResult | undefined;
};

type Tracked =
  | {
      readonly kind: "loading";
      readonly conversationId: ConversationId;
      readonly done: Promise<void>;
      /** Entries committed while loading; applied once the scan finished. */
      readonly buffer: EntryRecord[];
      /** The newest `pi.agent` model committed while loading; it beats the loaded one. */
      readonly agent: { latest?: { readonly model: ModelRef | undefined } };
      /** The newest `canopy.forks` value committed while loading; it beats the loaded one. */
      readonly forks: { latest?: ForksDoc };
    }
  /** The conversation has no `canopy.threads` row (yet). */
  | {
      readonly kind: "absent";
      readonly conversationId: ConversationId;
      readonly done: Promise<void>;
    }
  | {
      readonly kind: "thread";
      readonly conversationId: ConversationId;
      readonly done: Promise<void>;
      readonly detach: () => void;
    };

const SCAN_PAGE = 500;

/** The part of a `pi.agent` value (`AgentState`) the projection reads. */
const AgentModelSchema = z.object({
  model: z.object({ provider: z.string(), modelId: z.string() }).optional(),
});

function modelOf(value: unknown): ModelRef | undefined {
  const parsed = AgentModelSchema.safeParse(value);
  return parsed.success ? parsed.data.model : undefined;
}

function sameModel(a: ModelRef | undefined, b: ModelRef | undefined): boolean {
  return a?.provider === b?.provider && a?.modelId === b?.modelId;
}

/** A successful `propose_complete` result's details, as `pendingCompletion` reads them. */
function proposedCompletionOf(entry: EntryRecord): ProposeCompleteResult | undefined {
  if (!ToolResultEntry.is(entry)) return undefined;
  const message = entry.model?.[0];
  if (message?.role !== "toolResult") return undefined;
  if (message.toolName !== PROPOSE_COMPLETE_TOOL_NAME || message.isError) return undefined;
  const parsed = ProposeCompleteResultSchema.safeParse(message.details);
  return parsed.success ? parsed.data : undefined;
}

function addMessages(stats: MessageStats, entry: EntryRecord): MessageStats {
  if (stats.lastEntryId !== undefined && entry.id <= stats.lastEntryId) return stats;
  let { messageCount, lastMessageAt } = stats;
  for (const message of entry.model ?? []) {
    if (message.role === "user" || message.role === "assistant") messageCount += 1;
    lastMessageAt =
      lastMessageAt === undefined ? message.timestamp : Math.max(lastMessageAt, message.timestamp);
  }
  const proposedCompletion = proposedCompletionOf(entry) ?? stats.proposedCompletion;
  return { messageCount, lastMessageAt, lastEntryId: entry.id, proposedCompletion };
}

const NO_MESSAGES: MessageStats = {
  messageCount: 0,
  lastMessageAt: undefined,
  lastEntryId: undefined,
  proposedCompletion: undefined,
};

export function createThreadProjection({
  harness,
  log,
  context,
}: {
  harness: Harness;
  log: Logger;
  context: Context;
}): ThreadProjection {
  const tracked = new Map<string, Tracked>();
  const docs = new Map<string, { conversationId: ConversationId; doc: StoredThreadDoc }>();
  const stats = new Map<string, MessageStats>();
  const models = new Map<string, ModelRef>();
  const forks = new Map<string, ForksDoc>();
  const listeners = new Set<ProjectionListener>();
  let runtimeOf: ThreadRuntimeSource = () => IDLE_RUNTIME;
  let installRuntime: (loaded: Promise<void>) => void = () => undefined;
  const runtimeLoaded = new Promise<void>((resolve) => {
    installRuntime = resolve;
  });
  let stopped = false;

  const graph: ThreadGraph = {
    thread: (id) => docs.get(id)?.doc,
    openForkGroup: (id) => {
      const doc = forks.get(id);
      const group = doc === undefined ? undefined : openGroup(doc);
      return group === undefined
        ? null
        : groupProgress(group, (branchId) => docs.get(branchId)?.doc);
    },
    descendantProgress: (id) =>
      descendantProgress(
        id,
        (parentId) => forks.get(parentId),
        (branchId) => docs.get(branchId)?.doc,
      ),
  };

  function emit(change: ProjectionChange): void {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch (err) {
        log.error({ err, change }, "thread projection listener failed");
      }
    }
  }

  /**
   * A row change can change the status of the threads that depend on it (FR-12), and of its parent,
   * whose `Waiting n/m` counts its fork group's settled branches.
   */
  function emitUpsert(threadId: string): void {
    emit({ kind: "upsert", threadId });
    const parentId = docs.get(threadId)?.doc.parentId ?? null;
    if (parentId !== null && docs.has(parentId)) emit({ kind: "upsert", threadId: parentId });
    for (const [id, row] of docs) {
      if (id !== threadId && row.doc.dependsOn.includes(threadId)) {
        emit({ kind: "upsert", threadId: id });
      }
    }
  }

  function parseRow(key: string, value: unknown): StoredThreadDoc | undefined {
    const parsed = StoredThreadDocSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    log.error(
      { threadId: key, issues: parsed.error.issues },
      "invalid canopy.threads row; skipped",
    );
    return undefined;
  }

  function applyEntry(entry: EntryRecord): void {
    const key = String(entry.conversationId);
    const state = tracked.get(key);
    if (state === undefined) return;
    if (state.kind === "loading") {
      state.buffer.push(entry);
      return;
    }
    if (state.kind !== "thread") return;
    const before = stats.get(key) ?? NO_MESSAGES;
    const after = addMessages(before, entry);
    if (after === before) return;
    stats.set(key, after);
    emit({ kind: "upsert", threadId: key });
  }

  function parseForks(key: string, value: unknown): ForksDoc | undefined {
    if (value === undefined) return undefined;
    const parsed = ForksDocSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    log.error({ threadId: key, issues: parsed.error.issues }, "invalid canopy.forks; skipped");
    return undefined;
  }

  function setForks(key: string, doc: ForksDoc | undefined): void {
    if (doc === undefined) forks.delete(key);
    else forks.set(key, doc);
  }

  function applyForks(key: string, doc: ForksDoc | undefined): void {
    const state = tracked.get(key);
    if (state === undefined) return;
    if (state.kind === "loading") {
      if (doc !== undefined) state.forks.latest = doc;
      return;
    }
    if (state.kind !== "thread") return;
    setForks(key, doc);
    if (docs.has(key)) emit({ kind: "upsert", threadId: key });
  }

  function setModel(key: string, model: ModelRef | undefined): void {
    if (model === undefined) models.delete(key);
    else models.set(key, model);
  }

  function applyAgent(key: string, model: ModelRef | undefined): void {
    const state = tracked.get(key);
    if (state === undefined) return;
    if (state.kind === "loading") {
      state.agent.latest = { model };
      return;
    }
    if (state.kind !== "thread" || sameModel(models.get(key), model)) return;
    setModel(key, model);
    if (docs.has(key)) emit({ kind: "upsert", threadId: key });
  }

  async function countMessages(conversationId: ConversationId): Promise<MessageStats> {
    const conversation = await harness.conversation(conversationId, context);
    if (conversation === undefined) return NO_MESSAGES;
    let result = NO_MESSAGES;
    let cursor: Cursor | undefined;
    do {
      const page = await conversation.entries({ order: "ascending" }, SCAN_PAGE, cursor, context);
      for (const entry of page.items) result = addMessages(result, entry);
      cursor = page.next;
    } while (cursor !== undefined);
    return result;
  }

  async function load(
    key: string,
    conversationId: ConversationId,
    buffer: EntryRecord[],
    agent: Extract<Tracked, { kind: "loading" }>["agent"],
    forksLatest: Extract<Tracked, { kind: "loading" }>["forks"],
  ) {
    // Rows from observer calls that land before `observeDoc` resolves are newer than its `value`.
    let latest: { readonly doc: ThreadDoc | undefined } | undefined;
    const observation = await harness.observeDoc(
      ThreadDocs,
      key,
      {
        advance: (call) => {
          if (call.kind !== "value") return;
          const doc = call.retired && call.ops.length === 0 ? undefined : parseRow(key, call.value);
          if (tracked.get(key)?.kind !== "thread") {
            latest = { doc };
            return;
          }
          if (doc === undefined) {
            docs.delete(key);
            stats.delete(key);
            emit({ kind: "remove", threadId: key });
            return;
          }
          docs.set(key, { conversationId, doc });
          emitUpsert(key);
        },
        end: (end) => {
          if (end.kind === "listener_error") {
            log.error({ err: end.error, threadId: key }, "thread row observer ended");
          }
        },
      },
      context,
    );
    if (observation === undefined) return { kind: "absent" as const };
    if (stopped) {
      observation.detach();
      return { kind: "absent" as const };
    }
    const doc = latest === undefined ? parseRow(key, observation.value) : latest.doc;
    const [loadedAgent, loadedCount, loadedForks] = await Promise.all([
      harness.snapshot(AgentDoc, conversationId, context),
      countMessages(conversationId),
      harness.snapshot(ForksDocs, conversationId, context),
    ]);
    let counted = loadedCount;
    for (const entry of buffer) counted = addMessages(counted, entry);
    const model = agent.latest === undefined ? modelOf(loadedAgent) : agent.latest.model;
    const forkGroups = forksLatest.latest ?? parseForks(key, loadedForks);
    return {
      kind: "thread" as const,
      doc,
      counted,
      model,
      forkGroups,
      detach: () => observation.detach(),
    };
  }

  function track(conversationId: ConversationId): Promise<void> {
    const key = String(conversationId);
    const existing = tracked.get(key);
    if (existing !== undefined) return existing.done;
    const buffer: EntryRecord[] = [];
    const agent: Extract<Tracked, { kind: "loading" }>["agent"] = {};
    const forksLatest: Extract<Tracked, { kind: "loading" }>["forks"] = {};
    // Set synchronously so entries committed from now on are buffered, never lost.
    const done = load(key, conversationId, buffer, agent, forksLatest).then(
      (result) => {
        if (result.kind === "absent") {
          tracked.set(key, { kind: "absent", conversationId, done });
          return;
        }
        tracked.set(key, { kind: "thread", conversationId, done, detach: result.detach });
        stats.set(key, result.counted);
        setModel(key, result.model);
        setForks(key, result.forkGroups);
        if (result.doc !== undefined) {
          docs.set(key, { conversationId, doc: result.doc });
          emitUpsert(key);
        }
      },
      (err: unknown) => {
        tracked.delete(key);
        throw err;
      },
    );
    tracked.set(key, { kind: "loading", conversationId, done, buffer, agent, forks: forksLatest });
    return done;
  }

  /** A row written after its conversation was created: track the conversation again. */
  function retrack(key: string): void {
    const state = tracked.get(key);
    if (state?.kind !== "absent") return;
    tracked.delete(key);
    void track(state.conversationId).catch((err: unknown) => {
      log.error({ err, threadId: key }, "tracking a thread failed");
    });
  }

  function onCommit(publication: CommitPublication): void {
    for (const change of publication.changes) {
      if (change.type === "entry") {
        applyEntry(change.value);
      } else if (change.type === "conversation") {
        const id = change.value.id;
        if (tracked.has(String(id))) continue;
        // Observers must not call the Session synchronously (`dist/types.d.ts:1129`).
        queueMicrotask(() => {
          if (stopped) return;
          void track(id).catch((err: unknown) => {
            log.error({ err, conversationId: id }, "tracking a conversation failed");
          });
        });
      } else if (
        change.type === "document" &&
        change.kind === "change" &&
        change.record.kind === AgentDoc.definition.kind &&
        change.conversationId !== undefined
      ) {
        applyAgent(String(change.conversationId), modelOf(change.value));
      } else if (
        change.type === "document" &&
        change.kind === "change" &&
        change.record.kind === ForksDocs.definition.kind &&
        change.conversationId !== undefined
      ) {
        const key = String(change.conversationId);
        applyForks(key, parseForks(key, change.value));
      } else if (
        change.type === "document" &&
        change.kind === "change" &&
        change.record.kind === ThreadDocs.definition.kind &&
        change.record.key !== undefined
      ) {
        const key = change.record.key;
        queueMicrotask(() => {
          if (!stopped) retrack(key);
        });
      }
    }
  }

  const commits = harness.observeCommits({
    advance: onCommit,
    end: (end) => {
      if (end.kind === "listener_error") {
        log.error({ err: end.error }, "thread projection commit observer ended");
      }
    },
  });

  async function scan(): Promise<void> {
    let cursor: Cursor | undefined;
    do {
      const page = await harness.commit(
        (tx) => tx.scanConversations({ order: "ascending" }, SCAN_PAGE, cursor),
        context,
      );
      await Promise.all(page.items.map((record) => track(record.id)));
      cursor = page.next;
    } while (cursor !== undefined);
  }

  const started = scan();
  // `ready()` reports a failed scan; this only keeps an unawaited rejection from being unhandled.
  started.catch((err: unknown) => log.error({ err }, "thread projection scan failed"));
  // During the boot scan a dependency row may simply not be loaded yet, so warn only after it.
  let scanned = false;
  started.then(
    () => (scanned = true),
    () => undefined,
  );
  const warnedMissing = new Set<string>();

  /**
   * `isBlockingDependency` ignores a dependency missing from the projection; a lost row must still
   * be visible, so warn once per dependent and missing id for the life of this projection.
   */
  function warnMissingDependencies(threadId: string, doc: ThreadDoc): void {
    if (!scanned) return;
    for (const dependencyId of doc.dependsOn) {
      if (docs.has(dependencyId)) continue;
      const key = `${threadId}->${dependencyId}`;
      if (warnedMissing.has(key)) continue;
      warnedMissing.add(key);
      log.warn(
        { threadId, dependencyId },
        "dependency missing from the thread projection; ignored (FR-12)",
      );
    }
  }

  return {
    ready: () => started,
    thread(id) {
      const row = docs.get(id);
      if (row === undefined) return undefined;
      const counted = stats.get(id) ?? NO_MESSAGES;
      return {
        id,
        conversationId: row.conversationId,
        doc: row.doc,
        messageCount: counted.messageCount,
        lastActivityAt: Math.max(row.doc.createdAt, counted.lastMessageAt ?? 0),
        model: models.get(id),
        proposedCompletion: counted.proposedCompletion,
      };
    },
    threads() {
      const all: ProjectedThread[] = [];
      for (const id of docs.keys()) {
        const thread = this.thread(id);
        if (thread !== undefined) all.push(thread);
      }
      return all;
    },
    status(id) {
      const row = docs.get(id);
      if (row === undefined) return undefined;
      warnMissingDependencies(id, row.doc);
      return deriveStatus({ id, doc: row.doc }, graph, runtimeOf(id));
    },
    runtime(id) {
      return runtimeOf(id);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setRuntimeSource(source, loaded) {
      runtimeOf = source;
      installRuntime(loaded?.() ?? Promise.resolve());
    },
    async runtimeReady() {
      await started;
      await runtimeLoaded;
    },
    forkGroups(threadId) {
      return forks.get(threadId)?.groups ?? [];
    },
    forkGroup(groupId) {
      for (const [parentId, doc] of forks) {
        const group = doc.groups.find((g) => g.id === groupId);
        if (group !== undefined) return { parentId, group };
      }
      return undefined;
    },
    runtimeChanged(threadId) {
      if (docs.has(threadId)) emit({ kind: "upsert", threadId });
    },
    track,
    stop() {
      stopped = true;
      commits.detach();
      for (const state of tracked.values()) if (state.kind === "thread") state.detach();
      tracked.clear();
      listeners.clear();
    },
  };
}
