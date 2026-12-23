import type { DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { Capabilities } from "@pi-canopy/shared/harness";
import type { ThreadSnapshotMessage } from "@pi-canopy/shared/sync/sync";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { ThreadHeader } from "@pi-canopy/shared/threads/thread-header";
import type { ComposerState } from "@pi-canopy/shared/transcript/composer";
import type { ToolOutputTail } from "@pi-canopy/shared/transcript/transcript-parts";
import type { QueuedRow, TranscriptRow } from "@pi-canopy/shared/transcript/transcript-rows";
import type { ChatListItem } from "./chat-list-item";
import { assistantRow, idleComposer, MOCK_EPOCH, queuedRow, userRow } from "./row-builder";

/**
 * What the mock sends a subscriber of one thread: the contract's `thread.snapshot` body (rows,
 * composer, cards, `more`) plus the output tails of running tools, which go out as
 * `thread.toolOutput` after the snapshot. Rows are contract rows, built with `./row-builder`.
 */
export type ThreadView = {
  readonly rows: readonly TranscriptRow[];
  readonly composer: ComposerState;
  /** True when older rows exist (the first row is then an `earlier` row). */
  readonly more: boolean;
  readonly cards: readonly DecisionCard[];
  readonly toolOutput: readonly ToolOutputTail[];
};

/** A user row. `seq` is its position; the key is `u<seq>`. */
export function userEntry(
  seq: number,
  text: string,
  images: readonly { data: string; mimeType: string }[] = [],
) {
  return userRow({ seq, text, images });
}

/** An assistant row; see `assistantRow` for the options. */
export function assistantEntry(
  seq: number,
  options: Omit<Parameters<typeof assistantRow>[0], "seq">,
) {
  return assistantRow({ seq, ...options });
}

/** A thread's snapshot from its rows (`entries`); `composer` defaults to an idle one. */
export function threadView({
  entries,
  composer = idleComposer(),
  more = false,
  cards = [],
  toolOutput = [],
}: {
  entries: readonly TranscriptRow[];
  composer?: ComposerState;
  more?: boolean;
  cards?: readonly DecisionCard[];
  toolOutput?: readonly ToolOutputTail[];
}): ThreadView {
  return { rows: entries, composer, more, cards, toolOutput };
}

/** Every capability on, as the Pi harness reports on an open tree. */
export function allCapabilities(): Capabilities {
  const on = { on: true } as const;
  return {
    fork: on,
    setModel: on,
    setThinking: on,
    compact: on,
    retry: on,
    abort: on,
    steer: on,
    followUp: on,
    backgroundWork: on,
    terminal: on,
    usage: on,
    setupSteps: on,
    settingsPanel: on,
    toolApprovals: on,
    nativeAsks: on,
    agentProfiles: on,
  };
}

/** The contract's `ChatRow` of a mock thread: it fills `harness` (`pi`), the short id and tags. */
export function chatRowOf(thread: ChatListItem): ChatRow {
  return {
    id: thread.id,
    shortId: thread.shortId ?? thread.id,
    rootId: thread.rootId,
    parentId: thread.parentId,
    kind: thread.kind,
    title: thread.title,
    mode: thread.mode,
    lifecycle: thread.lifecycle,
    status: thread.status,
    archived: thread.archived,
    lastActivityAt: thread.lastActivityAt,
    tags: thread.tags ?? [],
    harness: "pi",
    messageCount: thread.messageCount,
    ...(thread.archivedAncestor === undefined ? {} : { archivedAncestor: thread.archivedAncestor }),
    ...(thread.closed === undefined ? {} : { closed: thread.closed }),
  };
}

/** The `thread.header` of a chat-list row (a stub when the thread is not in the list). */
export function threadHeader(id: string, item?: ChatListItem): ThreadHeader {
  return {
    id,
    shortId: item?.shortId ?? id.slice(0, 4),
    rootId: item?.rootId ?? id,
    parentId: item?.parentId ?? null,
    kind: item?.kind ?? "head",
    title: item?.title ?? id,
    mode: item?.mode ?? "discuss",
    lifecycle: item?.lifecycle ?? "active",
    status: item?.status ?? { kind: "idle" },
    archived: item?.archived ?? false,
    lastActivityAt: item?.lastActivityAt ?? MOCK_EPOCH,
    tags: item?.tags ?? [],
    tree: item?.archived
      ? { archived: true }
      : { archived: false, harness: "pi", capabilities: allCapabilities() },
    suggestedTags: item?.suggestedTags ?? [],
    pulledFrom: item?.pulledFrom ?? [],
    dependsOn: item?.dependsOn ?? [],
    ...(item?.brief === undefined ? {} : { brief: item.brief }),
    ...(item?.archivedAncestor === undefined ? {} : { archivedAncestor: item.archivedAncestor }),
    ...(item?.closed === undefined ? {} : { closed: item.closed }),
    ...(item?.taskId === undefined ? {} : { taskId: item.taskId }),
    ...(item?.started === undefined ? {} : { started: item.started }),
    ...(item?.driver === undefined
      ? {}
      : {
          driverRootId: item.driver.featureRootId,
          grow: {
            driver: {
              autoWake: item.driver.autoWake,
              ...(item.driver.featureRootId === undefined
                ? {}
                : { featureRootId: item.driver.featureRootId }),
              ...(item.driver.progress === undefined ? {} : { progress: item.driver.progress }),
              ...(item.driver.featureStatus === undefined
                ? {}
                : { featureStatus: item.driver.featureStatus }),
              ...(item.driver.trees === undefined ? {} : { trees: item.driver.trees }),
            },
            ...(item.pendingCompletion === undefined
              ? {}
              : { pendingCompletion: item.pendingCompletion }),
          },
        }),
  };
}

/** The composer with the run settings of the thread's chat-list row, as the server sends them. */
export function composerOf(base: ComposerState, item?: ChatListItem): ComposerState {
  return item === undefined ? base : { ...base, settings: item.settings };
}

/** The key and place of the build message waiting in the queue (W7.2): after every saved row. */
export const BUILD_QUEUED_KEY = "queued-build";
const BUILD_QUEUED_SEQ = 1_000_000_000;

/** The `queued` row of a build message waiting for a worktree; none when nothing waits. */
export function buildQueuedRows(item?: ChatListItem): QueuedRow[] {
  if (item?.queuedMessage === undefined) return [];
  const row = queuedRow({
    seq: BUILD_QUEUED_SEQ,
    mode: "followUp",
    text: item.queuedMessage.text,
    imageCount: item.queuedMessage.imageCount,
  });
  return [{ ...row, key: BUILD_QUEUED_KEY }];
}

/**
 * The `thread.snapshot` a subscriber gets: the view's rows, composer and cards, and the header of
 * the thread's chat-list row. Forks and plans follow as their own messages (CP3b).
 */
export function snapshotMessage(
  id: string,
  view: ThreadView,
  item?: ChatListItem,
): ThreadSnapshotMessage {
  return {
    type: "thread.snapshot",
    id,
    header: threadHeader(id, item),
    composer: composerOf(view.composer, item),
    rows: [...view.rows, ...buildQueuedRows(item)],
    more: view.more,
    cards: [...view.cards],
    forks: [],
    plans: [],
  };
}

/** A 1×1 transparent PNG, base64. */
export const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
