/** Where a node keeps its temporary files. `@pi-canopy/host/protocol/work-folders` makes the folder. */
import { ensureWorkFolder, workFolderPath } from "@pi-canopy/host/protocol/work-folders";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { GuardFolder } from "@/features/harness/port/harness";
import { shortThreadId } from "./worktrees";

/** Of a session that works in the user's project folder: other sessions can work there too. */
export function projectScratch(repoPath: string, threadId: ThreadId): GuardFolder {
  return { checkout: repoPath, name: shortThreadId(threadId) };
}

/** The path to tell a node; undefined when canopy cannot use it, for example because it is a link. */
export async function usableScratch(place: GuardFolder): Promise<string | undefined> {
  const folder = { ...place, area: "tmp" } as const;
  const found = await ensureWorkFolder(folder, { create: false });
  return found.kind === "failed" ? undefined : workFolderPath(folder);
}
