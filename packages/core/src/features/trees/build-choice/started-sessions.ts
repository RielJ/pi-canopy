/** The progress strip of a session that started others (GR-3): each one's state, and its word. */
import type { StartedSession } from "@pi-canopy/shared/threads/started-sessions";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import type { ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";
import type { TreeRecord } from "../records/thread-records";

export type StartedTree = {
  readonly tree: TreeRecord;
  /** Its threads that are not archived, the head included. */
  readonly nodes: readonly Pick<ThreadSummary, "id" | "status">[];
  readonly isMerged: boolean;
};

const WORKING: ReadonlySet<ThreadStatus["kind"]> = new Set([
  "building",
  "discussing",
  "splitting",
  "completing",
  "checking",
]);

/** What in the session needs the user first, then what works, else how its head is. */
function statusOf({ tree, nodes, isMerged }: StartedTree, own: ThreadStatus): ThreadStatus {
  if (isMerged) return { kind: "merged" };
  if (tree.closed !== null) return { kind: "done" };
  const statuses = [own, ...nodes.map(({ status }) => status)];
  return (
    statuses.find(({ kind }) => kind === "needs_you") ??
    statuses.find(({ kind }) => kind === "failed") ??
    statuses.find(({ kind }) => WORKING.has(kind)) ??
    own
  );
}

/** Leaves out abandoned sessions, and those the user archived. */
const isCounted = (tree: TreeRecord, isArchived: boolean): boolean =>
  !isArchived && tree.closed?.outcome !== "abandoned";

/** `merged` is part of `settled`. */
export type StartedCount = {
  readonly settled: number;
  readonly merged: number;
  readonly total: number;
};

/** How many of the sessions that `startedSessions` shows are merged or closed. */
export function countStarted(
  started: readonly {
    readonly tree: TreeRecord;
    readonly isArchived: boolean;
    readonly isMerged: boolean;
  }[],
): StartedCount {
  const counted = started.filter(({ tree, isArchived }) => isCounted(tree, isArchived));
  const settled = counted.filter(({ tree, isMerged }) => isMerged || tree.closed !== null);
  const merged = settled.filter(({ isMerged }) => isMerged);
  return { settled: settled.length, merged: merged.length, total: counted.length };
}

export function startedSessions(started: readonly StartedTree[]): StartedSession[] {
  return started.flatMap((entry) => {
    const { tree, nodes } = entry;
    const head = nodes.find(({ id }) => id === tree.id);
    if (head === undefined || !isCounted(tree, false)) return [];
    return [
      { rootId: tree.id, headId: head.id, title: tree.title, status: statusOf(entry, head.status) },
    ];
  });
}
