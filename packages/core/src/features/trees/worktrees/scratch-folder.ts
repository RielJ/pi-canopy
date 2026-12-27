/**
 * Where a node keeps files that are not the project's: its own temporary ones, and those it shares
 * with other nodes. `@pi-canopy/shared/work-folders/work-folders` has the rules.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import { type WorkArea, workFolderPath } from "@pi-canopy/shared/work-folders/work-folders";
import type { GuardFolder, SessionGuard } from "@/features/harness/port/harness";
import type { ThreadRecords } from "../records/thread-records";
import { ensureWorkFolder } from "./work-folder-disk";
import { removeWorkFolder } from "./work-folder-files";
import { shortThreadId } from "./worktrees";

/** Of a session that works in the user's project folder: other sessions can work there too. */
export function projectScratch(repoPath: string, threadId: ThreadId): GuardFolder {
  return { checkout: repoPath, name: shortThreadId(threadId) };
}

/** The files the nodes of a tree share. */
export function treeShared(repoPath: string, treeId: TreeId): GuardFolder {
  return { checkout: repoPath, name: shortThreadId(treeId) };
}

/** The folder a head can have in the project folder. Undefined for any other node. */
export function projectScratchOf(
  records: Pick<ThreadRecords, "getThread" | "getTree">,
  threadId: ThreadId,
): GuardFolder | undefined {
  const thread = records.getThread(threadId);
  const tree = thread?.parentId === null ? records.getTree(thread.treeId) : undefined;
  return tree === undefined ? undefined : projectScratch(tree.repo.path, threadId);
}

/** False: there was none. */
export const removeProjectScratch = (place: GuardFolder): Promise<boolean> =>
  removeWorkFolder({ ...place, area: "tmp" });

/** False: there was none. */
export const removeTreeShared = (place: GuardFolder): Promise<boolean> =>
  removeWorkFolder({ ...place, area: "shared" });

/** The paths to tell a node. */
export type WorkFolderPaths = {
  readonly scratch?: string | undefined;
  readonly shared?: string | undefined;
};

/** Undefined when canopy cannot use it, for example because it is a link. */
async function usablePath(place: GuardFolder, area: WorkArea): Promise<string | undefined> {
  const folder = { ...place, area };
  const found = await ensureWorkFolder(folder, { create: false });
  return found.kind === "failed" ? undefined : workFolderPath(folder);
}

/** None for a node that only reads. */
export async function usableFolders({
  writes,
  scratch,
  shared,
}: Pick<SessionGuard, "writes" | "scratch" | "shared">): Promise<WorkFolderPaths> {
  if (!writes) return {};
  return {
    scratch: scratch === undefined ? undefined : await usablePath(scratch, "tmp"),
    shared: shared === undefined ? undefined : await usablePath(shared, "shared"),
  };
}
