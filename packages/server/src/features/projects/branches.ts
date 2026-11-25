/**
 * `GET /projects/:id/branches`: the project's local branches, most recent commit first, and the
 * checked-out branch. Feeds the New chat base-branch picker. A path that is missing or is not a git
 * repo lists nothing, so the picker shows no choices instead of an error.
 */
import type { ListBranchesResponse } from "@pi-canopy/shared/api/endpoints";
import { git, readHead } from "@/features/threads/repo";

export async function listBranches(path: string): Promise<ListBranchesResponse> {
  const [refs, head] = await Promise.all([
    git(path, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"]),
    readHead(path),
  ]);
  if (refs.kind !== "ok") return { branches: [], current: null };
  const branches = refs.stdout.split("\n").filter((line) => line !== "");
  return { branches, current: head.branch };
}
