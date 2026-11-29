/**
 * The feature branch of a HEAD-led root: its name and its creation. An Improve launch (FR-I6) and
 * a root's promotion (tree-roles FR-R3) both use these, so both name and create it the same way.
 */
import type { Context } from "@earendil-works/chord/context";
import { featureBranchName } from "@pi-canopy/shared/feature-roots/feature-root";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describeFailure, runGit } from "@/features/build/git";
import { threadSlug } from "@/features/build/naming";

/** `canopy/feat-<slug>`, with `-2`, `-3`… when a live root of the repo already has the name. */
export function freeBranchName(input: {
  readonly threads: readonly { readonly doc: ThreadDoc }[];
  readonly repoPath: string;
  readonly title: string;
}): string {
  const taken = new Set(
    input.threads
      .filter((t) => t.doc.deletedAt === undefined && t.doc.repo?.path === input.repoPath)
      .flatMap((t) => (t.doc.featureBranch === undefined ? [] : [t.doc.featureBranch])),
  );
  const slug = threadSlug(input.title);
  let name = featureBranchName(slug);
  for (let n = 2; taken.has(name); n += 1) name = featureBranchName(`${slug}-${n}`);
  return name;
}

/**
 * Create `branch` from `base` unless it exists (a retry after a crash finds it). Null when the
 * branch exists afterwards, else what git said.
 */
export async function ensureGitBranch(input: {
  readonly cwd: string;
  readonly branch: string;
  readonly base: string;
  readonly context: Context;
}): Promise<string | null> {
  const { cwd, branch, base, context } = input;
  const exists = async () =>
    (
      await runGit({
        cwd,
        args: ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`],
        context,
      })
    ).kind === "ok";
  if (await exists()) return null;
  const args = ["branch", "--no-track", "--", branch, `refs/heads/${base}`];
  const created = await runGit({ cwd, args, context });
  if (created.kind === "ok") return null;
  // A concurrent create of the same branch won the race: the branch is there, which is the goal.
  return (await exists()) ? null : describeFailure(args, created);
}
