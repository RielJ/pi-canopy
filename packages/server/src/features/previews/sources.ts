/**
 * The previews source: the runs feature names where a thread's preview runs
 * (`@/features/runs/preview-target`), and this turns a commit into a checkout.
 *
 * - A live worktree is used as is.
 * - A commit gets a scratch worktree of its own, `preview-<threadId>` next to the node's discuss
 *   scratch, so a `run` from the node never moves the code under a running dev server. The
 *   scratch helper installs dependencies on create, and again only when a lockfile changed.
 * - `behind` counts the commits the thread's target gained since the preview started, for the
 *   Refresh hint.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { runGit } from "@/features/build/git";
import type { PreviewTarget } from "@/features/runs/preview-target";
import type { ScratchWorktrees } from "@/features/runs/tools/scratch";
import type { PreviewSources } from "./preview-manager";

export type PreviewTargetOf = (threadId: string) => Promise<PreviewTarget | undefined>;

export function previewScratchId(threadId: string): string {
  return `preview-${threadId}`;
}

export function createPreviewSources({
  targetOf,
  scratch,
}: {
  targetOf: PreviewTargetOf;
  scratch: Pick<ScratchWorktrees, "ensure">;
}): Required<PreviewSources> {
  return {
    async prepare({ threadId, log }) {
      const target = await targetOf(threadId);
      if (target === undefined) throw new Error("This thread has no repo to run a preview in");
      if (target.kind === "worktree") {
        return { cwd: target.path, source: { kind: "worktree", path: target.path } };
      }
      log(`[pi-canopy] Checking out ${target.commit.slice(0, 12)} for the preview`);
      const result = await scratch.ensure(
        {
          repoPath: target.repoPath,
          rootId: target.rootId,
          threadId: previewScratchId(target.threadId),
          commit: target.commit,
        },
        BACKGROUND_CONTEXT,
      );
      if (!result.ok) throw new Error(result.reason);
      if (result.notice !== undefined) log(`[pi-canopy] ${result.notice}`);
      return {
        cwd: result.path,
        source: { kind: "commit", commit: target.commit, behind: 0 },
      };
    },

    async behind({ threadId, commit }) {
      const target = await targetOf(threadId);
      if (target?.kind !== "commit" || target.commit === commit) return 0;
      const counted = await runGit({
        cwd: target.repoPath,
        args: ["rev-list", "--count", `${commit}..${target.commit}`],
      });
      if (counted.kind !== "ok") return 0;
      const count = Number(counted.stdout.trim());
      return Number.isInteger(count) && count >= 0 ? count : 0;
    },
  };
}
