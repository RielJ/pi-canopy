/**
 * Tasks follow the threads that took them (tracker spec FR-T4). A thread whose work lands on its
 * session's branch finishes its task when that branch is merged into base; any other thread when it
 * is done. A dropped thread gives its task back.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { ThreadRecords, WorkEvent } from "@/features/trees/records/thread-records";
import { featureWorktree, type WorktreeRecords } from "@/features/trees/worktrees/worktree-records";
import type { TaskService } from "./task-service";

export type FollowWork = {
  /** Runs inside the write that changed the thread. */
  onWork(event: WorkEvent): void;
  /** The tree's branch is in base: what its HEAD and its finished nodes worked on is done. */
  onMerged(treeId: TreeId): void;
};

export function createFollowWork({
  tasks,
  records,
  worktrees,
  mergedAt,
}: {
  tasks: () => Pick<TaskService, "followThread" | "noteMerged">;
  records: () => Pick<ThreadRecords, "getThread" | "listThreads" | "batch">;
  worktrees: Pick<WorktreeRecords, "list">;
  mergedAt: (treeId: TreeId) => number | undefined;
}): FollowWork {
  /** Whether what the node did reaches base only with its session's branch. */
  function waitsForMerge(threadId: ThreadId, treeId: TreeId): boolean {
    return (
      featureWorktree(worktrees, treeId) !== undefined &&
      worktrees.list({ threadId, all: true }).some(({ branch }) => branch !== null)
    );
  }

  const nodesOf = (treeId: TreeId) =>
    records()
      .listThreads({ treeId, archived: true })
      .filter(({ id }) => id !== treeId);

  function finish(treeId: TreeId): void {
    const { followThread } = tasks();
    followThread({ threadId: treeId, event: "completed" });
    for (const { id, lifecycle } of nodesOf(treeId)) {
      if (lifecycle === "completed") followThread({ threadId: id, event: "completed" });
    }
  }

  return {
    onWork({ threadId, event }) {
      const thread = records().getThread(threadId);
      if (thread === undefined) return;
      const { followThread } = tasks();
      const { treeId } = thread;
      if (thread.parentId !== null) {
        // Neither its end nor a new message to it says whether its work is in base.
        if (event !== "dropped" && waitsForMerge(threadId, treeId)) return;
        followThread({ threadId, event });
        return;
      }
      switch (event) {
        case "completed":
          finish(treeId);
          break;
        case "dropped":
          for (const id of [treeId, ...nodesOf(treeId).map((node) => node.id)]) {
            followThread({ threadId: id, event });
          }
          break;
        case "reopened":
          if (mergedAt(treeId) === undefined) followThread({ threadId, event });
          break;
        default: {
          const _exhaustive: never = event;
          return _exhaustive;
        }
      }
    },
    onMerged: (treeId) =>
      records().batch(() => {
        finish(treeId);
        tasks().noteMerged(treeId);
        for (const { id, lifecycle } of nodesOf(treeId)) {
          if (lifecycle === "completed") tasks().noteMerged(id);
        }
      }),
  };
}
