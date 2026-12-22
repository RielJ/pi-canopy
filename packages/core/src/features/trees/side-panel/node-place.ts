/**
 * Where a node's files are now, without making a folder: its own worktree or that of the nearest
 * ancestor with one, on disk or only as a branch once cleanup removed it. Undefined: the node works
 * in the repo itself.
 */
import { stat } from "node:fs/promises";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { ownWorktree } from "../sessions/node-folders";
import type { WorktreeRecord } from "../worktrees/worktree-records";
import type { Worktrees } from "../worktrees/worktrees";

export type NodePlace = {
  readonly record: WorktreeRecord;
  /** The folder is there. */
  readonly isOnDisk: boolean;
  /** The worktree is the node's own, not an ancestor's. */
  readonly isOwn: boolean;
};

export type NodePlaces = (thread: ThreadRecord) => Promise<NodePlace | undefined>;

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export function createNodePlaces({
  records,
  worktrees,
}: {
  records: Pick<ThreadRecords, "getThread">;
  worktrees: Pick<Worktrees, "recordOf">;
}): NodePlaces {
  return async (thread) => {
    for (
      let at: ThreadRecord | undefined = thread;
      at !== undefined;
      at = at.parentId === null ? undefined : records.getThread(at.parentId)
    ) {
      const kind = ownWorktree(at);
      // A build node that has not started has no worktree yet: it will start from the one above.
      const record = kind === null ? undefined : worktrees.recordOf({ threadId: at.id, kind });
      if (record === undefined) continue;
      return { record, isOnDisk: await isDirectory(record.path), isOwn: at.id === thread.id };
    }
    return undefined;
  };
}
