import { z } from "zod";

/**
 * Feature roots (loop factory FR-I6, FR-I11, FR-M3–M5): the merge and cleanup results shared by
 * the HTTP routes and the `merge_feature` / `cleanup_feature` tools.
 */

/** The feature branch of a slug (FR-I6). */
export function featureBranchName(slug: string): string {
  return `canopy/feat-${slug}`;
}

/**
 * Merge into base (FR-M3). A refusal (dirty checkout, base checked out in another worktree) is
 * not a result: the route answers 409 `conflict` and the tool fails, both with the refusal text.
 * - `merged`: `sha` is the merge commit on the base branch.
 * - `already_merged`: a repeat (FR-M5); nothing changed.
 * - `conflict`: the merge was aborted and the checkout left as it was; `files` are repo-relative.
 */
export const MergeFeatureResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("merged"), sha: z.string().min(1) }),
  z.object({ result: z.literal("already_merged") }),
  z.object({ result: z.literal("conflict"), files: z.array(z.string()).min(1) }),
]);
export type MergeFeatureResult = z.infer<typeof MergeFeatureResultSchema>;

/**
 * Clean up or Keep (FR-M4). `kept`: only the offer was hidden; the lists are empty. `done`:
 * removed worktrees (absolute paths), branches deleted with `git branch -d`, and branches kept
 * because they are not merged into base. Items already gone are skipped (FR-M5).
 */
export const CleanupFeatureResultSchema = z.object({
  cleanup: z.enum(["done", "kept"]),
  removedWorktrees: z.array(z.string()),
  deletedBranches: z.array(z.string()),
  unmergedBranches: z.array(z.string()),
});
export type CleanupFeatureResult = z.infer<typeof CleanupFeatureResultSchema>;
