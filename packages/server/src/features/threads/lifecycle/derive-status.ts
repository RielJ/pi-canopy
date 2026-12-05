import type { QueuedMessage } from "@pi-canopy/shared/api/views";
import type { OpenAskView } from "@pi-canopy/shared/journal/messaging";
import type { PendingApproval } from "@pi-canopy/shared/threads/approval";
import { reopenStop, type ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { isHeadLed, threadRole } from "@pi-canopy/shared/threads/thread-role";
import {
  THREAD_STATUS_PRECEDENCE,
  type ThreadStatus,
  type ThreadStatusKind,
} from "@pi-canopy/shared/threads/thread-status";

/** Why a thread needs the user (§12.3, §12.4), taken from the status schema so it cannot drift. */
export type NeedsYouCause = Extract<ThreadStatus, { kind: "needs_you" }>["cause"];

/**
 * The node's one open `ask` to another node (tree workflow C5, C5a); null when none is open. An
 * ask to you ends the turn instead and shows as `needsYou: "ask_user"`.
 */
export type OpenAsk = (
  | {
      readonly to: "parent";
      /** The node the ask went to first, when the timeout handed it to the parent. */
      readonly handedOverFrom: string | null;
    }
  | { readonly to: "node"; readonly nodeId: string; readonly title: string }
) & {
  /** What the graph node shows, so the user can answer in the recipient's place (C5b). */
  readonly view: OpenAskView;
};

/** Where the node's gate is (tree workflow K4, U3); null when no gate runs or waits. */
export type GateState =
  | { readonly state: "queued"; readonly since: number }
  | { readonly state: "checking" };

/** Run state the graph documents do not hold. M1.6 (runs) and M4 (build queue) supply it. */
export type TurnStarter = "you" | "node";

export type ThreadRuntime = {
  /** `active` while a run works on an input. */
  readonly run: "idle" | "active";
  /** `runFailure` reason of the last run, or of a failed completion summary; null when it succeeded. */
  readonly lastRunFailure: string | null;
  /** 1-based build queue position; null when not queued. */
  readonly queuePosition: number | null;
  /** The completion summary runs in the background (§12.3). */
  readonly completing: boolean;
  /**
   * Why the branch's last completion turn failed (no `write_summary`, an error, or an abort), until
   * Retry, Complete with a summary, or Drop clears it (§12.3); null when none failed.
   */
  readonly completionFailure: string | null;
  readonly needsYou: NeedsYouCause | null;
  /**
   * Who started the newest turn: `you` (your message, or Done), `node` (a child question or report,
   * a relayed answer, any server wake), or null when unknown. A turn you steered into counts as yours.
   */
  readonly turnStartedBy: TurnStarter | null;
  /** A dependency got new commits after this worktree started (§12.4). */
  readonly behindDep: boolean;
  /** The build message waiting in the queue (W7.2); null when no build waits. */
  readonly queuedMessage: QueuedMessage | null;
  /** Tool calls parked until the user approves them; the run waits on them. */
  readonly approvals: readonly PendingApproval[];
  readonly openAsk: OpenAsk | null;
  readonly gate: GateState | null;
};

/** Runtime of a thread with no run history: what every thread reports until M1.6 fills the seam in. */
export const IDLE_RUNTIME: ThreadRuntime = {
  run: "idle",
  lastRunFailure: null,
  queuePosition: null,
  completing: false,
  completionFailure: null,
  needsYou: null,
  turnStartedBy: null,
  behindDep: false,
  queuedMessage: null,
  approvals: [],
  openAsk: null,
  gate: null,
};

/** Settled and total branches of a fork group (FR-6, FR-8); `splitting`: a split runs on it (W10.4). */
export type ForkGroupProgress = {
  readonly settled: number;
  readonly total: number;
  readonly splitting: boolean;
};

/** What `deriveStatus` reads from the graph projection besides the thread itself. */
export type ThreadGraph = {
  thread(id: string): ThreadDoc | undefined;
  /** The thread's open fork group (FR-7: at most one), or null. M1 has no fork groups. */
  openForkGroup(threadId: string): ForkGroupProgress | null;
  /**
   * Settled and total of every descendant (children of all its groups, recursively), so a Done
   * sub-head whose Build child is Done but has live children still waits (tree workflow U1).
   */
  descendantProgress(threadId: string): { readonly settled: number; readonly total: number };
};

/** A thread as the projection holds it: `ThreadDoc` carries no id, and fork groups are looked up by id. */
export type ThreadNode = { readonly id: string; readonly doc: ThreadDoc };

type StatusInput = {
  readonly thread: ThreadDoc;
  readonly id: string;
  readonly graph: ThreadGraph;
  readonly runtime: ThreadRuntime;
};

type StatusOf<K extends ThreadStatusKind> = Extract<ThreadStatus, { kind: K }>;

/**
 * A thread that is dropped or deleted (tombstoned) has left the graph's work: nothing waits on it
 * (FR-12 note) and it unblocks nothing (FR-13).
 */
export function isRetired(thread: ThreadDoc): boolean {
  return thread.lifecycle === "dropped" || thread.deletedAt !== undefined;
}

/**
 * The one dependency rule (FR-12 note, FR-13; the FR-24 start-point planner uses it too): a
 * dependency keeps its dependent waiting while it is not Done. A dependency that is Done, dropped,
 * deleted, or missing from the projection does not block. A missing row can only be a lost or never
 * written row; waiting on it would wait forever. The projection logs missing ids.
 */
export function isBlockingDependency(dep: ThreadDoc | undefined): boolean {
  return dep !== undefined && !isRetired(dep) && dep.lifecycle !== "completed";
}

/**
 * Tree workflow U1: a Done discuss sub-head with a live descendant is not finished, so it shows
 * `waiting` with every descendant counted. Null for any other thread.
 */
function liveSubtree({ id, thread, graph }: StatusInput): StatusOf<"waiting"> | null {
  if (thread.lifecycle !== "completed" || thread.kind === "head" || thread.mode !== "discuss")
    return null;
  const { settled, total } = graph.descendantProgress(id);
  return settled < total ? { kind: "waiting", settled, total } : null;
}

/**
 * A feature driver whose plan launched into a HEAD-led feature root (thread-structure B1). The
 * HEAD leads the feature from there: the driver can neither launch more (`HEAD_LEADS_FEATURE`)
 * nor mark the feature done (`HEAD_MARKS_DONE`), and no node event wakes it. Its job ended at
 * Launch, so it is Done while it sits idle: its finished last turn does not need you. A run, a
 * failure, an approval or an `ask_user` still shows as usual.
 */
function handedOff({ id, thread, graph, runtime }: StatusInput): boolean {
  if (thread.featureRootId === undefined) return false;
  const root = graph.thread(thread.featureRootId);
  if (root === undefined || root.featureOf !== id || !isHeadLed(root)) return false;
  return (
    runtime.run === "idle" &&
    runtime.lastRunFailure === null &&
    runtime.approvals.length === 0 &&
    (runtime.needsYou === null || runtime.needsYou === "turn_finished")
  );
}

/**
 * One condition per status. The mapped type makes the compiler demand a rule for every status kind;
 * `deriveStatus` walks them in `THREAD_STATUS_PRECEDENCE` order, so this object's key order does not
 * matter and the precedence has one source.
 */
const RULES: { readonly [K in ThreadStatusKind]: (input: StatusInput) => StatusOf<K> | null } = {
  archived: ({ thread }) => (thread.archived ? { kind: "archived" } : null),
  dropped: ({ thread }) => (thread.lifecycle === "dropped" ? { kind: "dropped" } : null),
  // A Done feature node whose integration into the feature branch conflicts is not finished for the
  // user: it falls through to Needs you (FR-M2). Only feature-merge sets this cause on a Done node.
  // So does one whose parent stopped reopening it (thread-structure FR-R1, FR-R2). A Done sub-head
  // with a live descendant falls through to Waiting (tree workflow U1). A driver that handed its
  // feature to a HEAD is Done while idle (`handedOff`).
  done: (input) =>
    (input.thread.lifecycle === "completed" &&
      input.runtime.needsYou !== "merge_conflict" &&
      reopenStop(input.thread.verdicts) === null &&
      liveSubtree(input) === null) ||
    handedOff(input)
      ? { kind: "done" }
      : null,
  completing: ({ runtime }) => (runtime.completing ? { kind: "completing" } : null),
  checking: ({ runtime }) => (runtime.gate?.state === "checking" ? { kind: "checking" } : null),
  checks_queued: ({ runtime }) =>
    runtime.gate?.state === "queued" ? { kind: "checks_queued", since: runtime.gate.since } : null,
  waiting_on_node: ({ runtime }) =>
    runtime.openAsk?.to === "node"
      ? { kind: "waiting_on_node", nodeId: runtime.openAsk.nodeId, title: runtime.openAsk.title }
      : null,
  waiting_on_parent: ({ runtime }) => {
    if (runtime.openAsk?.to !== "parent") return null;
    const from = runtime.openAsk.handedOverFrom;
    return from === null
      ? { kind: "waiting_on_parent" }
      : { kind: "waiting_on_parent", handedOverFrom: from };
  },
  // A run parked on an approval is not working: it falls through to Needs you.
  building: ({ thread, runtime }) =>
    runtime.run === "active" && thread.mode === "build" && runtime.approvals.length === 0
      ? { kind: "building" }
      : null,
  discussing: ({ thread, runtime }) =>
    runtime.run === "active" && thread.mode === "discuss" && runtime.approvals.length === 0
      ? { kind: "discussing" }
      : null,
  splitting: ({ id, graph }) =>
    graph.openForkGroup(id)?.splitting === true ? { kind: "splitting" } : null,
  queued: ({ runtime }) =>
    runtime.queuePosition === null ? null : { kind: "queued", position: runtime.queuePosition },
  // Only feature-merge sets `mergeState`, and only on a feature root's HEAD (FR-M3).
  merged: ({ thread }) => (thread.mergeState === "merged" ? { kind: "merged" } : null),
  // A failed completion is the actionable failure (Retry), so it wins over the run's own failure.
  failed: ({ runtime }) => {
    const reason = runtime.completionFailure ?? runtime.lastRunFailure;
    return reason === null ? null : { kind: "failed", reason };
  },
  waiting: (input) => {
    const { id, thread, graph } = input;
    // You must act (an ask, an approval, a stop): Needs you, even while the children work. A
    // finished turn is not your move, so the thread still waits on them.
    const cause = needsYouCause(input);
    if (cause !== null && cause !== "turn_finished") return null;
    const subtree = liveSubtree(input);
    if (subtree !== null) return subtree;
    // Drivers are standalone: a group left on the Improve HEAD from before waits on nothing.
    if (thread.kind === "head" && thread.system === "improve") return null;
    // A Build node does not wait on its children: they wait on it, and start on its branch when it
    // is Done (thread-structure FR-P1, FR-R5). Only a HEAD or Discuss node shows Waiting n/m.
    if (thread.kind !== "head" && thread.mode === "build") return null;
    const group = graph.openForkGroup(id);
    // An empty group (a split that failed or has not proposed yet) waits on nothing: no "waiting 0/0".
    if (group === null || group.total === 0) return null;
    return { kind: "waiting", settled: group.settled, total: group.total };
  },
  waiting_on_sibling: ({ thread, graph }) =>
    thread.dependsOn.some((id) => isBlockingDependency(graph.thread(id)))
      ? { kind: "waiting_on_sibling" }
      : null,
  behind_dep: ({ runtime }) => (runtime.behindDep ? { kind: "behind_dep" } : null),
  ready: ({ thread }) => (thread.lifecycle === "draft" ? { kind: "ready" } : null),
  needs_you: (input) => {
    const cause = needsYouCause(input);
    return cause === null ? null : { kind: "needs_you", cause };
  },
  idle: () => ({ kind: "idle" }),
};

/** Why the user must act on the thread, or null. */
function needsYouCause(input: StatusInput): NeedsYouCause | null {
  const { thread, runtime } = input;
  if (runtime.approvals.length > 0) return "approval";
  return runTurnCause(input) ?? reopenStop(thread.verdicts) ?? editStop(thread);
}

/**
 * The run's own Needs-you cause. A finished turn is the user's move only when it answered them:
 * - A draft has not started its brief: a turn it ran early (an ask from another node answered
 *   before its dependencies were Done) neither hides Waiting on sibling nor keeps it from Ready.
 * - A HEAD or sub-head of a HEAD-led tree whose turn a node started (a child question or report,
 *   a relayed answer, a server wake) asked you nothing, so it can still roll up (K6).
 */
function runTurnCause({ thread, graph, runtime }: StatusInput): NeedsYouCause | null {
  if (runtime.needsYou !== "turn_finished") return runtime.needsYou;
  if (thread.lifecycle === "draft") return null;
  if (runtime.turnStartedBy === "node" && leadsHeadLedGroup(thread, graph)) return null;
  return runtime.needsYou;
}

/** The HEAD or a sub-head of a HEAD-led tree; not its Build nodes, helpers, or the Improve driver. */
function leadsHeadLedGroup(thread: ThreadDoc, graph: ThreadGraph): boolean {
  const role = threadRole(thread, (id) => graph.thread(id));
  return role === "feature_head" || role === "sub_head";
}

/** Tree-roles FR-DE6: a Discuss node whose edits stopped landing needs you. */
function editStop(thread: Pick<ThreadDoc, "discussEdit">): "edit_blocked" | null {
  return thread.discussEdit?.blocked === undefined ? null : "edit_blocked";
}

/** FR-12: the first status in `THREAD_STATUS_PRECEDENCE` whose condition holds. Pure. */
export function deriveStatus(
  thread: ThreadNode,
  graph: ThreadGraph,
  runtime: ThreadRuntime,
): ThreadStatus {
  const input: StatusInput = { thread: thread.doc, id: thread.id, graph, runtime };
  for (const kind of THREAD_STATUS_PRECEDENCE) {
    const status = RULES[kind](input);
    if (status !== null) return status;
  }
  // `idle` always matches and is last in the precedence, so the loop never gets here.
  return { kind: "idle" };
}
