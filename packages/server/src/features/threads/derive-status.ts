/**
 * `deriveStatus` (spec FR-12, §12.3, §12.4): the one pure function that computes a thread's status.
 *
 * Spec §6 puts this function in `packages/shared`. It lives here until M2, which moves this file to
 * `packages/shared/src/features/threads/derive-status.ts` unchanged except for its import specifier
 * (`@pi-canopy/shared` becomes a relative import). Keep it pure so that move stays mechanical: import
 * only from `@pi-canopy/shared`, and no server, harness, or I/O code.
 *
 * The server is the only caller (spec §5.3): the thread projection calls it, routes never do, and
 * clients never compute status.
 */
import {
  THREAD_STATUS_PRECEDENCE,
  type ThreadDoc,
  type ThreadStatus,
  type ThreadStatusKind,
} from "@pi-canopy/shared";

/** Why a thread needs the user (§12.3, §12.4), taken from the status schema so it cannot drift. */
export type NeedsYouCause = Extract<ThreadStatus, { kind: "needs_you" }>["cause"];

/** Run state the graph documents do not hold. M1.6 (runs) and M4 (build queue) supply it. */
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
  /** A dependency got new commits after this worktree started (§12.4). */
  readonly behindDep: boolean;
};

/** Runtime of a thread with no run history: what every thread reports until M1.6 fills the seam in. */
export const IDLE_RUNTIME: ThreadRuntime = {
  run: "idle",
  lastRunFailure: null,
  queuePosition: null,
  completing: false,
  completionFailure: null,
  needsYou: null,
  behindDep: false,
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
 * One condition per status. The mapped type makes the compiler demand a rule for every status kind;
 * `deriveStatus` walks them in `THREAD_STATUS_PRECEDENCE` order, so this object's key order does not
 * matter and the precedence has one source.
 */
const RULES: { readonly [K in ThreadStatusKind]: (input: StatusInput) => StatusOf<K> | null } = {
  archived: ({ thread }) => (thread.archived ? { kind: "archived" } : null),
  dropped: ({ thread }) => (thread.lifecycle === "dropped" ? { kind: "dropped" } : null),
  done: ({ thread }) => (thread.lifecycle === "completed" ? { kind: "done" } : null),
  completing: ({ runtime }) => (runtime.completing ? { kind: "completing" } : null),
  building: ({ thread, runtime }) =>
    runtime.run === "active" && thread.mode === "build" ? { kind: "building" } : null,
  discussing: ({ thread, runtime }) =>
    runtime.run === "active" && thread.mode === "discuss" ? { kind: "discussing" } : null,
  splitting: ({ id, graph }) =>
    graph.openForkGroup(id)?.splitting === true ? { kind: "splitting" } : null,
  queued: ({ runtime }) =>
    runtime.queuePosition === null ? null : { kind: "queued", position: runtime.queuePosition },
  // A failed completion is the actionable failure (Retry), so it wins over the run's own failure.
  failed: ({ runtime }) => {
    const reason = runtime.completionFailure ?? runtime.lastRunFailure;
    return reason === null ? null : { kind: "failed", reason };
  },
  waiting: ({ id, graph }) => {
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
  needs_you: ({ runtime }) =>
    runtime.needsYou === null ? null : { kind: "needs_you", cause: runtime.needsYou },
  idle: () => ({ kind: "idle" }),
};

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
