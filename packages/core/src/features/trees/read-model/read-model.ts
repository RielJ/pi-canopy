/**
 * The read model (§5): tree and thread records plus each session's activity, built into the
 * contract's views. Reads go to the records; the harness answers only for activity and rows.
 */
import type { BackgroundRunBadge } from "@pi-canopy/shared/background-runs/background-runs";
import type { TreeHarness } from "@pi-canopy/shared/harness";
import type { DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import type { ProjectId, ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { NeedsYouView } from "@pi-canopy/shared/needs-you/needs-you";
import type { ReviewView } from "@pi-canopy/shared/review/review";
import type { ComposerState } from "@pi-canopy/shared/transcript/composer";
import type { TreeEdge, TreeNode, TreeSummary } from "@pi-canopy/shared/tree/tree";
import type { NextRow } from "@pi-canopy/shared/sync/next-rows";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { ThreadHeader } from "@pi-canopy/shared/threads/thread-header";
import type { StartedSessions } from "@pi-canopy/shared/threads/started-sessions";
import type { ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";
import { shortIds } from "@pi-canopy/shared/threads/short-id";
import type { Logger } from "pino";
import type { SessionActivity } from "@/features/harness/port/harness";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { treeHarnessView } from "@/features/harness/registry/tree-harness";
import type { NodeWaits } from "../cards/node-waits";
import { isAwaited } from "../children/child-state";
import { openBelow } from "../children/settle";
import { openDeps } from "../children/start-ready";
import type { ReadFeatureMerge } from "../graft/feature-merge-state";
import { progressOf } from "./feature-progress";
import type { NeedsYou } from "../needs-you/needs-you";
import { firstLine, nextRows } from "../next/next-rows";
import type { PullRecords } from "../pulls/pull-records";
import type { NodeSessions } from "../sessions/node-sessions";
import { countStarted, type StartedCount, startedSessions } from "../build-choice/started-sessions";
import type { ThreadRecord, ThreadRecords, TreeRecord } from "../records/thread-records";
import type { ReviewApprovals } from "../review/review-approvals";
import { reviewView } from "../review/review-view";
import { lastReplyText, turnResult } from "./users-move";
import {
  chatRow,
  composerState,
  runBadges,
  threadHeader,
  threadStatus,
  threadSummary,
  treeEdges,
  treeNode,
  treeSummary,
} from "./views";

const IDLE: SessionActivity = { kind: "idle" };

export interface ReadModel {
  listTrees(args: { readonly projectId?: ProjectId }): Promise<TreeSummary[]>;
  treeSummary(id: TreeId): Promise<TreeSummary | undefined>;
  listChats(args: {
    readonly rootId?: TreeId;
    readonly projectId?: ProjectId;
    readonly archived?: boolean;
  }): Promise<ChatRow[]>;
  chat(id: ThreadId): Promise<ChatRow | undefined>;
  header(id: ThreadId): Promise<ThreadHeader | undefined>;
  composer(id: ThreadId): Promise<ComposerState | undefined>;
  /** What the thread's session does; undefined when its harness cannot be reached. */
  activity(id: ThreadId): Promise<SessionActivity | undefined>;
  /** The open cards of the thread, oldest first. */
  cards(id: ThreadId): DecisionCard[];
  /** What the thread and the ones below it ask the user; undefined for an unknown thread. */
  needsYou(id: ThreadId): NeedsYouView | undefined;
  /** The Your-turn rows of one tree, one project or everything, in display order. */
  nextRows(args: {
    readonly rootId?: TreeId | undefined;
    readonly projectId?: ProjectId | undefined;
  }): Promise<NextRow[]>;
  treeNodes(id: TreeId): Promise<TreeNode[] | undefined>;
  /** The tree's review gate; undefined when it has nothing to graft. */
  review(id: TreeId): Promise<ReviewView | undefined>;
  /** Includes archived threads, like `treeNodes`. */
  treeEdges(id: TreeId): TreeEdge[] | undefined;
  treeHarness(tree: TreeRecord): TreeHarness;
}

export function createReadModel({
  records,
  registry,
  waits,
  needsYou,
  pulls,
  featureMerge,
  approvals,
  sleepOf,
  log,
}: {
  records: ThreadRecords;
  registry: HarnessRegistry;
  /** What the nodes wait on. Absent: the views show no cards. */
  waits?: NodeWaits;
  /** Absent: every Needs-you view is empty. */
  needsYou?: NeedsYou;
  /** Absent: no header names a pulled node. */
  pulls?: Pick<PullRecords, "pulledFrom">;
  /** Absent: no tree has a feature to graft. */
  featureMerge?: ReadFeatureMerge;
  approvals?: Pick<ReviewApprovals, "approvedAt">;
  /** Whether a thread's session sleeps. Absent: every session shows as awake. */
  sleepOf?: NodeSessions["sleepState"];
  /** Absent: a transcript that cannot be read is not logged. */
  log?: Pick<Logger, "warn">;
}): ReadModel {
  const treeHarness = (tree: TreeRecord): TreeHarness =>
    treeHarnessView({ registry, harness: tree.harness, archived: false });

  /** Undefined when the harness is offline or unknown. Idle without a session, or a gone one. */
  const reachedActivity = async (
    thread: ThreadRecord,
    tree: TreeRecord,
  ): Promise<SessionActivity | undefined> => {
    if (thread.sessionId === null) return IDLE;
    const health = registry.lastHealth(tree.harness);
    if (!health.ok || health.value.kind === "unavailable") return undefined;
    const harness = registry.get(tree.harness);
    if (!harness.ok) return undefined;
    const activity = await harness.value.activity({ sessionId: thread.sessionId });
    return activity.ok ? activity.value : IDLE;
  };
  const activityOf = async (thread: ThreadRecord, tree: TreeRecord): Promise<SessionActivity> =>
    (await reachedActivity(thread, tree)) ?? IDLE;

  /** The node's live background runs. An idle session has none, so its runs are not read. */
  const backgroundOf = async (
    thread: ThreadRecord,
    tree: TreeRecord,
    activity: SessionActivity,
  ): Promise<BackgroundRunBadge[]> => {
    const harness = registry.get(tree.harness);
    if (activity.kind === "idle" || thread.sessionId === null || !harness.ok) return [];
    const { backgroundWork } = harness.value.capabilities;
    if (!backgroundWork.on) return [];
    const runs = await backgroundWork.backgroundRuns({ sessionId: thread.sessionId });
    return runs.ok ? runBadges(runs.value) : [];
  };

  /** The last answer of each finished turn. The rows are built often, and a transcript is long. */
  const answers = new Map<ThreadId, { readonly endedAt: number; readonly text: string }>();

  /** The `endedAt` of the turn whose unreadable answer was logged. */
  const warned = new Map<ThreadId, number>();

  /** What the node said last, for a node whose turn finished. Empty when it cannot be read. */
  const replyOf = async (thread: ThreadRecord, tree: TreeRecord): Promise<string> => {
    const state = thread.lastTurn?.state;
    const harness = registry.get(tree.harness);
    if (state?.kind !== "completed" || thread.sessionId === null || !harness.ok) return "";
    const known = answers.get(thread.id);
    if (known?.endedAt === state.endedAt) return known.text;
    const { endedAt } = state;
    const entries = await harness.value
      .transcript({ sessionId: thread.sessionId })
      .catch((err: unknown) => {
        if (warned.get(thread.id) !== endedAt) {
          warned.set(thread.id, endedAt);
          log?.warn({ err, threadId: thread.id }, "a node's last answer could not be read");
        }
        return undefined;
      });
    // Not kept: the answer shows again once the session can be read.
    if (entries?.ok !== true) return "";
    const text = firstLine(lastReplyText(entries.value));
    answers.set(thread.id, { endedAt, text });
    return text;
  };

  /** Short ids are unique over every thread, so they are computed over all of them. */
  const shortIdOf = (): ((id: ThreadId) => string) => {
    const ids = shortIds(records.listThreads({ archived: true }).map((thread) => thread.id));
    return (id) => ids.get(id) ?? id;
  };

  /**
   * A draft canopy starts on its own once what it depends on is done and the build limit has room.
   * A draft the user made waits for the user, so it counts only while a dependency holds it.
   */
  const waitsToStart = (thread: ThreadRecord, tree: TreeRecord): boolean =>
    thread.lifecycle === "draft" &&
    tree.closed === null &&
    (isAwaited(thread) || openDeps(thread, records).length > 0);

  const isMerged = async (tree: TreeRecord): Promise<boolean> =>
    (await featureMerge?.(tree))?.mergeState === "merged";

  /**
   * The sessions a head waits for once its turn finished. Undefined when none is open, or when the
   * summary it proposed waits for the user.
   */
  const openStarted = async (
    head: ThreadRecord,
    tree: TreeRecord,
  ): Promise<StartedCount | undefined> => {
    if (head.parentId !== null || tree.closed !== null) return undefined;
    if (head.lastTurn?.state.kind !== "completed" || head.pendingCompletion !== null) {
      return undefined;
    }
    const started = await Promise.all(
      records.listTrees({ driverId: head.id }).map(async (one) => ({
        tree: one,
        isArchived: records.getThread(one.id)?.archived !== false,
        isMerged: await isMerged(one),
      })),
    );
    const count = countStarted(started);
    return count.settled < count.total ? count : undefined;
  };

  const statusOf = (
    thread: ThreadRecord,
    tree: TreeRecord,
    activity: SessionActivity,
    started?: StartedCount,
  ) =>
    threadStatus({
      thread,
      activity,
      started,
      wait: waits?.waitOf(thread.id),
      turn:
        tree.closed === null
          ? turnResult(thread, () => openBelow(records, thread).length > 0)
          : undefined,
      waitsToStart: waitsToStart(thread, tree),
    });

  /**
   * The tree's feature, once its HEAD has a branch of its own. Side quests and the user's forks are
   * not part of it: they never report, so a graft would wait for them forever. A HEAD that builds
   * alone counts as the one node, done while it does not work.
   */
  const featureOf = async (tree: TreeRecord): Promise<FeatureView | undefined> => {
    const nodes = records.listThreads({ treeId: tree.id }).filter(isAwaited);
    const merge = await featureMerge?.(tree);
    if (merge === undefined) return undefined;
    const of = tree.driverId === null ? {} : { of: tree.driverId };
    const head = records.getThread(tree.id);
    if (nodes.length === 0 && head !== undefined) {
      const isQuiet = (await activityOf(head, tree)).kind === "idle" && head.lastTurn !== null;
      return { ...merge, ...of, progress: { done: isQuiet ? 1 : 0, total: 1, needsYou: 0 } };
    }
    const statuses = await Promise.all(
      nodes.map(async (node) => ({
        kind: node.kind,
        status: statusOf(node, tree, await activityOf(node, tree)),
      })),
    );
    return {
      ...merge,
      ...of,
      progress: progressOf(statuses),
    };
  };
  const reviewOf = async (tree: TreeRecord): Promise<ReviewView | undefined> =>
    reviewView(await featureOf(tree), approvals?.approvedAt(tree.id));

  const summaries = async (
    threads: readonly ThreadRecord[],
  ): Promise<
    Array<{
      thread: ThreadRecord;
      tree: TreeRecord;
      activity: SessionActivity;
      summary: ThreadSummary;
    }>
  > => {
    const shortId = shortIdOf();
    const trees = new Map<TreeId, TreeRecord | undefined>();
    const treeOf = (id: TreeId): TreeRecord | undefined => {
      if (!trees.has(id)) trees.set(id, records.getTree(id));
      return trees.get(id);
    };
    const built = await Promise.all(
      threads.map(async (thread) => {
        const tree = treeOf(thread.treeId);
        if (tree === undefined) return undefined;
        const activity = await activityOf(thread, tree);
        const status = statusOf(thread, tree, activity, await openStarted(thread, tree));
        const mayRest = activity.kind === "idle" && thread.lifecycle === "active";
        const sleep = mayRest && !thread.archived ? await sleepOf?.(thread.id) : undefined;
        return {
          thread,
          tree,
          activity,
          summary: threadSummary({ thread, shortId: shortId(thread.id), status, sleep }),
        };
      }),
    );
    return built.filter((entry) => entry !== undefined);
  };

  const summaryOfTree = async (tree: TreeRecord): Promise<TreeSummary> =>
    treeSummary({
      tree,
      harness: treeHarness(tree),
      threads: records.listThreads({ treeId: tree.id, archived: true }),
      feature: await featureOf(tree),
    });

  /** Undefined for a session that started none. */
  const startedOf = async (head: ThreadRecord): Promise<StartedSessions | undefined> => {
    const trees = head.parentId === null ? records.listTrees({ driverId: head.id }) : [];
    if (trees.length === 0) return undefined;
    const started = await Promise.all(
      trees.map(async (tree) => ({
        tree,
        nodes: (await summaries(records.listThreads({ treeId: tree.id }))).map(
          ({ summary }) => summary,
        ),
        isMerged: await isMerged(tree),
      })),
    );
    const isOpen = records.getTree(head.treeId)?.closed === null;
    return {
      sessions: startedSessions(started),
      ...(head.pendingCompletion === null || !isOpen
        ? {}
        : { completeSummary: head.pendingCompletion }),
    };
  };

  return {
    treeHarness,

    async listTrees({ projectId }) {
      const trees = records.listTrees(projectId === undefined ? {} : { projectId });
      return Promise.all(trees.map(summaryOfTree));
    },

    async treeSummary(id) {
      const tree = records.getTree(id);
      return tree === undefined ? undefined : summaryOfTree(tree);
    },

    async listChats({ rootId, projectId, archived }) {
      const threads = records.listThreads({
        ...(rootId === undefined ? {} : { treeId: rootId }),
        ...(projectId === undefined ? {} : { projectId }),
        ...(archived === undefined ? {} : { archived }),
      });
      const built = await summaries(threads);
      return built.map(chatRow);
    },

    async chat(id) {
      const thread = records.getThread(id);
      if (thread === undefined) return undefined;
      const [built] = await summaries([thread]);
      return built === undefined ? undefined : chatRow(built);
    },

    async header(id) {
      const thread = records.getThread(id);
      if (thread === undefined) return undefined;
      const [built] = await summaries([thread]);
      if (built === undefined) return undefined;
      return threadHeader({
        ...built,
        harness: treeHarness(built.tree),
        pulledFrom: pulls?.pulledFrom(id) ?? [],
        started: await startedOf(thread),
      });
    },

    async composer(id) {
      const thread = records.getThread(id);
      if (thread === undefined) return undefined;
      const tree = records.getTree(thread.treeId);
      if (tree === undefined) return undefined;
      const activity = await activityOf(thread, tree);
      return composerState({ thread, harness: treeHarness(tree), activity });
    },

    async activity(id) {
      const thread = records.getThread(id);
      const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
      return thread === undefined || tree === undefined ? undefined : reachedActivity(thread, tree);
    },

    cards: (id) => waits?.cardsOf(id) ?? [],

    async nextRows({ rootId, projectId }) {
      const built = await summaries(
        records.listThreads({ treeId: rootId, projectId, archived: true }),
      );
      const replies = new Map<ThreadId, string>();
      await Promise.all(
        built.map(async ({ thread, tree, summary: { status } }) => {
          if (status.kind !== "needs_you" || status.cause !== "turn_finished") return;
          replies.set(thread.id, await replyOf(thread, tree));
        }),
      );
      return nextRows({
        summaries: built.map(({ summary }) => summary),
        cardsOf: (id) => waits?.cardsOf(id) ?? [],
        replyOf: (id) => replies.get(id) ?? "",
      });
    },

    needsYou: (id) => (needsYou === undefined ? { open: [], answered: [] } : needsYou.view(id)),

    treeEdges(id) {
      if (records.getTree(id) === undefined) return undefined;
      return treeEdges(records.listThreads({ treeId: id, archived: true }));
    },

    async review(id) {
      const tree = records.getTree(id);
      return tree === undefined ? undefined : reviewOf(tree);
    },

    async treeNodes(id) {
      const tree = records.getTree(id);
      if (tree === undefined) return undefined;
      const threads = records.listThreads({ treeId: id, archived: true });
      const built = await summaries(threads);
      const counts = needsYou?.openCounts(id);
      const review = await reviewOf(tree);
      return Promise.all(
        built.map(async ({ activity, ...entry }) =>
          treeNode({
            ...entry,
            threads,
            badges: waits?.badgesOf(entry.thread.id),
            needsYou: counts?.get(entry.thread.id),
            reviewState: entry.thread.id === id ? review?.state : undefined,
            backgroundRuns: await backgroundOf(entry.thread, entry.tree, activity),
          }),
        ),
      );
    },
  };
}
