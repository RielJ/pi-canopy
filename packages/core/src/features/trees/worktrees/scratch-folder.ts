/** Where a node keeps its temporary files. `@pi-canopy/host/protocol/work-folders` makes the folder. */
import { ensureWorkFolder, workFolderPath } from "@pi-canopy/host/protocol/work-folders";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { GuardFolder } from "@/features/harness/port/harness";
import type { ThreadRecords } from "../records/thread-records";
import { removeWorkFolder } from "./work-folder-files";
import { shortThreadId } from "./worktrees";

/** Of a session that works in the user's project folder: other sessions can work there too. */
export function projectScratch(repoPath: string, threadId: ThreadId): GuardFolder {
  return { checkout: repoPath, name: shortThreadId(threadId) };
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

/** The path to tell a node; undefined when canopy cannot use it, for example because it is a link. */
export async function usableScratch(place: GuardFolder): Promise<string | undefined> {
  const folder = { ...place, area: "tmp" } as const;
  const found = await ensureWorkFolder(folder, { create: false });
  return found.kind === "failed" ? undefined : workFolderPath(folder);
}
