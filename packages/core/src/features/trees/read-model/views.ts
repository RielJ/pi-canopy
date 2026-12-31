/**
 * Pure builders from tree and thread records (plus the harness's activity) to the contract's views
 * (§5 read model). They read capability flags through `TreeHarness`, never the harness id (AR-2).
 */
import type {
  BackgroundRun,
  BackgroundRunBadge,
} from "@pi-canopy/shared/background-runs/background-runs";
import type { FeatureView } from "@pi-canopy/shared/grow/grow";
import type { TreeHarness } from "@pi-canopy/shared/harness";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { ComposerState, WhenBusy } from "@pi-canopy/shared/transcript/composer";
import type { ReviewState } from "@pi-canopy/shared/review/review";
import type { TreeEdge, TreeNode, TreeSummary } from "@pi-canopy/shared/tree/tree";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import type { StartedSessions } from "@pi-canopy/shared/threads/started-sessions";
import type { ThreadHeader } from "@pi-canopy/shared/threads/thread-header";
import type {
  ClosedTreeView,
  SessionSleepState,
  ThreadSummary,
  WorkTime,
} from "@pi-canopy/shared/threads/thread-summary";
import type { SessionActivity } from "@/features/harness/port/harness";
import type { StartedCount } from "../build-choice/started-sessions";
import type { NodeWait, WaitBadges } from "../cards/node-waits";
import { isBlocked, isUserFork, waitState } from "../children/child-state";
import { briefText } from "../messages/node-texts";
import { continuedBy, type ThreadRecord, type TreeRecord } from "../records/thread-records";
import type { TurnResult } from "./users-move";

const SHORT_SHA_LENGTH = 7;

/**
 * A thread's status from its record and its session's activity. Built here: `archived`, `dropped`,
 * `done` (records), `discussing` / `building` (a running or background session, by mode),
 * `waiting_on_node` / `waiting_on_parent`, `failed` (its last turn), `needs_you` (an open ask or
 * card, else a finished turn), `blocked` (its last report says so), `waiting_on_command` (no turn
 * runs, and a command it started does), `waiting` (its turn finished, and sessions it started are open),
 * `waiting_on_sibling` (a draft canopy starts later), else `idle`. The other kinds in
 * `THREAD_STATUS_PRECEDENCE` (queued, merged, …) are added by the features that own them, each in its
 * precedence slot.
 */
export function threadStatus(args: {
  readonly thread: ThreadRecord;
  readonly activity: SessionActivity;
  /** What the node waits on, when it is parked. */
  readonly wait?: NodeWait | undefined;
  /** What its last turn left for the user. */
  readonly turn?: TurnResult | undefined;
  /** A shell command it started still runs, and not for so long that it counts as a dev server. */
  readonly awaitsCommand?: boolean | undefined;
  /** The sessions it started, while one is open and it has nothing of its own for the user. */
  readonly started?: Pick<StartedCount, "settled" | "total"> | undefined;
  /** It has not started: canopy starts it later, or what it depends on is still open. */
  readonly waitsToStart?: boolean | undefined;
}): ThreadStatus {
  const { thread, activity, wait, turn, awaitsCommand, started, waitsToStart = false } = args;
  if (thread.archived) return { kind: "archived" };
  if (thread.lifecycle === "dropped") return { kind: "dropped" };
  if (thread.lifecycle === "completed") return { kind: "done" };
  if (wait?.kind === "node") {
    return { kind: "waiting_on_node", nodeId: wait.nodeId, title: wait.title };
  }
  if (wait?.kind === "parent") {
    const { handedOverFrom } = wait;
    return {
      kind: "waiting_on_parent",
      ...(handedOverFrom === undefined ? {} : { handedOverFrom }),
    };
  }
  const needsYou: ThreadStatus | undefined =
    wait === undefined ? undefined : { kind: "needs_you", cause: wait.cause };
  // A turn its harness holds on the card is not working.
  if (needsYou !== undefined && wait?.isHeld === true) return needsYou;
  switch (activity.kind) {
    case "running":
    case "compacting":
    case "background":
      return thread.mode === "build" ? { kind: "building" } : { kind: "discussing" };
    case "idle":
      if (turn?.kind === "failed") return turn;
      if (needsYou !== undefined) return needsYou;
      if (isBlocked(thread)) return { kind: "blocked" };
      if (awaitsCommand === true) return { kind: "waiting_on_command" };
      if (started !== undefined) {
        return { kind: "waiting", settled: started.settled, total: started.total };
      }
      if (turn !== undefined) return { kind: "needs_you", cause: "turn_finished" };
      return { kind: waitsToStart ? "waiting_on_sibling" : "idle" };
    default: {
      const _exhaustive: never = activity;
      return _exhaustive;
    }
  }
}

export function threadSummary(args: {
  readonly thread: ThreadRecord;
  readonly shortId: string;
  readonly status: ThreadStatus;
  readonly sleep?: SessionSleepState | undefined;
  readonly work?: WorkTime | undefined;
}): ThreadSummary {
  const { thread, shortId, status, sleep, work } = args;
  return {
    id: thread.id,
    shortId,
    number: thread.number,
    nodeLabel: thread.label,
    rootId: thread.treeId,
    parentId: thread.parentId,
    ...(thread.afterId === null ? {} : { afterId: thread.afterId }),
    ...(thread.startedEarly ? { startedEarly: true as const } : {}),
    kind: thread.kind,
    title: thread.title,
    mode: thread.mode,
    lifecycle: thread.lifecycle,
    status,
    ...(sleep === undefined ? {} : { sleep }),
    archived: thread.archived,
    lastActivityAt: thread.lastActivityAt,
    ...(work === undefined ? {} : { work }),
    tags: [...thread.tags],
  };
}

export function closedTreeView(tree: TreeRecord): ClosedTreeView | undefined {
  if (tree.closed === null) return undefined;
  return {
    rootId: tree.id,
    outcome: tree.closed.outcome,
    reason: tree.closed.reason,
    at: tree.closed.at,
  };
}

function withClosed(tree: TreeRecord): { closed?: ClosedTreeView } {
  const closed = closedTreeView(tree);
  return closed === undefined ? {} : { closed };
}

function baseShortSha(tree: TreeRecord): { baseShortSha?: string } {
  const sha = tree.repo.baseSha.slice(0, SHORT_SHA_LENGTH);
  return sha === "" ? {} : { baseShortSha: sha };
}

export function treeSummary(args: {
  readonly tree: TreeRecord;
  readonly harness: TreeHarness;
  /** The tree's threads, archived ones included. */
  readonly threads: readonly ThreadRecord[];
  readonly feature?: FeatureView | undefined;
}): TreeSummary {
  const { tree, harness, threads, feature } = args;
  const lastActivityAt = threads.reduce(
    (latest, thread) => Math.max(latest, thread.lastActivityAt),
    tree.createdAt,
  );
  return {
    id: tree.id,
    title: tree.title,
    ...(tree.projectId === null ? {} : { projectId: tree.projectId }),
    tree: harness,
    repo: { ...tree.repo },
    ...baseShortSha(tree),
    createdAt: tree.createdAt,
    lastActivityAt,
    threadCount: threads.length,
    ...(feature === undefined ? {} : { feature }),
    ...withClosed(tree),
  };
}

export function chatRow(args: {
  readonly summary: ThreadSummary;
  readonly thread: ThreadRecord;
  readonly tree: TreeRecord;
}): ChatRow {
  const { summary, thread, tree } = args;
  return {
    ...summary,
    harness: tree.harness,
    messageCount: thread.messageCount,
    ...withClosed(tree),
  };
}

/** Not built yet: `archivedAncestor`, gate, chain. */
export function threadHeader(args: {
  readonly summary: ThreadSummary;
  readonly thread: ThreadRecord;
  readonly tree: TreeRecord;
  readonly harness: TreeHarness;
  readonly pulledFrom: readonly ThreadRecord["id"][];
  /** On a head that started other sessions. */
  readonly started?: StartedSessions | undefined;
}): ThreadHeader {
  const { summary, thread, tree, harness, pulledFrom, started } = args;
  return {
    ...summary,
    tree: harness,
    ...baseShortSha(tree),
    ...(thread.brief === null
      ? {}
      : { brief: briefText({ brief: thread.brief, doneWhen: thread.doneWhen }) }),
    suggestedTags: [...thread.suggestedTags],
    pulledFrom: [...pulledFrom],
    dependsOn: [...thread.dependsOn],
    ...(started === undefined ? {} : { started }),
    ...withClosed(tree),
  };
}

/**
 * The composer with its defaults: no banner (fork groups are not built), and the thread's own run
 * settings over the global defaults (root inheritance is not built). Busy options follow the
 * capability flags: `interrupt` needs `abort`.
 */
export function composerState(args: {
  readonly thread: ThreadRecord;
  readonly harness: TreeHarness;
  readonly activity: SessionActivity;
}): ComposerState {
  const { thread, harness, activity } = args;
  const busyOptions: WhenBusy[] = [];
  if (!harness.archived) {
    const { capabilities } = harness;
    if (capabilities.steer.on) busyOptions.push("steer");
    if (capabilities.followUp.on) busyOptions.push("followUp");
    if (capabilities.abort.on) busyOptions.push("interrupt");
  }
  // The profile and skills are for the prompt; the settings panel has no field for them.
  const { startAs: _hidden, ...runSettings } = thread.runSettings;
  return {
    running: activity.kind === "running",
    busyOptions,
    banner: null,
    settings: { ...defaultRunSettingsView(), ...runSettings },
  };
}

/** A graph edge's id: its kind and both ends, so the same link always has the same id. */
export function treeEdge(args: {
  readonly kind: TreeEdge["kind"];
  readonly source: ThreadRecord["id"];
  readonly target: ThreadRecord["id"];
  readonly need?: string | undefined;
  readonly handOver?: TreeEdge["handOver"];
}): TreeEdge {
  const { kind, source, target, need, handOver } = args;
  return {
    id: `${kind}:${source}:${target}`,
    kind,
    source,
    target,
    ...(need === undefined ? {} : { need }),
    ...(handOver === undefined ? {} : { handOver }),
  };
}

/** A tree's edges: parent to child, and to a thread from each one it waits for or comes after. */
export function treeEdges(threads: readonly ThreadRecord[]): TreeEdge[] {
  const ids = new Map(threads.map((thread) => [thread.id, thread]));
  return threads.flatMap((thread) => [
    ...(thread.parentId !== null && ids.has(thread.parentId)
      ? [treeEdge({ kind: "parent", source: thread.parentId, target: thread.id })]
      : []),
    ...thread.dependsOn
      .flatMap((id) => ids.get(id) ?? [])
      .map((dep) =>
        treeEdge({
          kind: "dependency",
          source: dep.id,
          target: thread.id,
          need: thread.needs[dep.id],
          handOver: thread.handOvers[dep.id] === undefined ? undefined : waitState(thread, dep),
        }),
      ),
    ...continuedBy(thread)
      .filter((id) => ids.has(id) && !thread.dependsOn.includes(id))
      .map((id) => treeEdge({ kind: "builds_on", source: id, target: thread.id })),
  ]);
}

function nodeLabel(thread: ThreadRecord): TreeNode["label"] {
  if (thread.kind === "head") return "HEAD";
  if (thread.lifecycle === "draft") return "DRAFT";
  return "THREAD";
}

const FORK_GROUP_PREFIX = "fg-";

/**
 * The user's forks of one node are a group (`isUserFork`). A child a node proposed is in none, nor
 * is a side quest.
 */
export const forkGroupId = (thread: ThreadRecord): string | null =>
  thread.parentId === null || !isUserFork(thread) ? null : forkGroupIdOf(thread.parentId);

/** The id of the one fork group a node has. */
export const forkGroupIdOf = (threadId: ThreadId): string => `${FORK_GROUP_PREFIX}${threadId}`;

/** The node a fork group is of. */
export const forkGroupSource = (groupId: string): ThreadId | undefined =>
  groupId.startsWith(FORK_GROUP_PREFIX) ? groupId.slice(FORK_GROUP_PREFIX.length) : undefined;

/** A node's runs with a member still running. */
export function runBadges(runs: readonly BackgroundRun[]): BackgroundRunBadge[] {
  return runs.flatMap(({ runId, kind, members }) => {
    const finished = members.filter((member) => member.status !== "running").length;
    return finished === members.length ? [] : [{ runId, kind, finished, total: members.length }];
  });
}

/** Not built yet: goal, chain and gate. */
export function treeNode(args: {
  readonly summary: ThreadSummary;
  readonly thread: ThreadRecord;
  readonly tree: TreeRecord;
  /** The tree's threads, to count the ones this node unblocks. */
  readonly threads: readonly ThreadRecord[];
  readonly badges?: WaitBadges | undefined;
  /** The dropped nodes that keep it from starting. */
  readonly pausedBy?: readonly ThreadId[] | undefined;
  /** The other nodes of the loop it waits in for ever. */
  readonly stuckWith?: readonly ThreadId[] | undefined;
  /** The open asks for the user from this node and the ones below it. */
  readonly needsYou?: number | undefined;
  readonly backgroundRuns?: readonly BackgroundRunBadge[] | undefined;
  /** On a feature root's head only. */
  readonly reviewState?: ReviewState | undefined;
}): TreeNode {
  const { summary, thread, tree, threads, badges, needsYou = 0, backgroundRuns = [] } = args;
  const { reviewState, pausedBy = [], stuckWith = [] } = args;
  return {
    ...summary,
    label: nodeLabel(thread),
    forkGroupId: forkGroupId(thread),
    archivedInTree: thread.archived,
    ...withClosed(tree),
    modelShortName: thread.runSettings.model?.id ?? null,
    unblocks: threads.filter(
      (other) =>
        other.dependsOn.includes(thread.id) &&
        (other.handOvers[thread.id] === undefined || waitState(other, thread) === "open"),
    ).length,
    ...badges,
    ...(pausedBy.length > 0 ? { pausedBy: [...pausedBy] } : {}),
    ...(stuckWith.length > 0 ? { stuckWith: [...stuckWith] } : {}),
    ...(reviewState === undefined ? {} : { reviewState }),
    // The contract counts for a head or a sub-head; another node shows its own status.
    ...(needsYou > 0 && thread.role === "lead" ? { needsYou } : {}),
    ...(backgroundRuns.length > 0 ? { backgroundRuns: [...backgroundRuns] } : {}),
  };
}
