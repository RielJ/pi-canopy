/**
 * Where a pi node's git work happens. A HEAD launched on a feature branch gets one at launch: its
 * `branch` is the branch its children start from. A build child gets one when it first opens
 * (`node-worktree.ts`): its own worktree on its own branch, cut from its parent's branch.
 * A tree launched outside git has none, and its children work in their parent's folder.
 */
import { z } from "zod";
import { type DocKey, docKind } from "@/features/engine/ports/tree-store";

export const PiNodeGitSchema = z.strictObject({
  /** The project's checkout; worktrees are added from it. */
  repoPath: z.string().min(1),
  /** The branch the node works on; for a HEAD, the branch its children start from. */
  branch: z.string().min(1),
  /** A feature HEAD's only: the branch Merge into base squashes `branch` into, e.g. `main`. */
  mergeInto: z.string().min(1).optional(),
  /** A HEAD's only: the commit `branch` started from, for the root's `about <sha>`. */
  baseSha: z.string().min(1).optional(),
  /** The node's own worktree. Absent for a HEAD that works in the project's checkout. */
  worktree: z
    .strictObject({
      path: z.string().min(1),
      /** The branch it was cut from: the parent's `branch`. The node must not move it. */
      base: z.string().min(1),
      /** The commit the node started from, after its dependencies merged in. */
      startSha: z.string().min(1),
    })
    .optional(),
});
export type PiNodeGit = z.infer<typeof PiNodeGitSchema>;

/** Keyed by node id, scoped to the tree's root id. */
export const PiGitDocs = docKind("pi.git", PiNodeGitSchema);

export function gitKey(treeId: string, nodeId: string): DocKey {
  return { scope: treeId, key: nodeId };
}
