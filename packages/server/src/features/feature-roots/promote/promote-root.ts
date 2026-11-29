/**
 * Promote a plain root to a HEAD-led feature root (tree-roles FR-R2 to FR-R5).
 *
 * A root a user or a tracker task started is plain: it has no feature branch, so a Build child has
 * nowhere to land and nothing judges it. The first Build start, plan launch or Discuss edit in its
 * tree promotes it, the way an Improve launch makes a feature root:
 * 1. create `canopy/feat-<slug>` from `repo.baseBranch` (`feature-branch.ts`);
 * 2. one commit: `lead: "head"`, `featureBranch`, `featureBase` (the old base), `budget`, and
 *    `repo.baseBranch` at the feature branch so nodes fork from it.
 *
 * Idempotent: a root that already leads its tree is left alone, inside the commit too, so two
 * triggers racing promote once. A root without a repository is never promoted (FR-R4). Promotions
 * of one repository run one at a time, so two roots with one title never take one branch name.
 */
import { applyAgentFor } from "@/features/runs/agent-for";
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { agentRole, threadRole } from "@pi-canopy/shared/threads/thread-role";
import { launchBudget } from "@pi-canopy/shared/tree-metrics/tree-budget";
import { resolveRepo } from "@/features/threads/repo";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { ensureGitBranch, freeBranchName } from "../feature-branch";

export type PromoteResult =
  | { readonly kind: "promoted"; readonly featureBranch: string }
  /** Already HEAD-led, the Improve root, not a root, or no repository: nothing to do. */
  | { readonly kind: "unchanged" }
  | { readonly kind: "failed"; readonly message: string };

/** Promotes `rootId` when it is a plain root with a repository. */
export type RootPromoter = (rootId: string) => Promise<PromoteResult>;

// One chain per repository path, shared by every promoter in the process (plans and runs each make
// one): the name check and the branch create must not interleave.
const repoChains = new Map<string, Promise<unknown>>();

function serialPerRepo<R>(repoPath: string, run: () => Promise<R>): Promise<R> {
  const next = (repoChains.get(repoPath) ?? Promise.resolve()).then(run);
  const settled = next.catch(() => undefined);
  repoChains.set(repoPath, settled);
  void settled.then(() => {
    if (repoChains.get(repoPath) === settled) repoChains.delete(repoPath);
  });
  return next;
}

/** Live nodes under the root, at least 1: the budget's node count (FR-R5). */
function liveNodes(threads: readonly { id: string; doc: ThreadDoc }[], rootId: string): number {
  const n = threads.filter(
    (t) => t.id !== rootId && t.doc.rootId === rootId && t.doc.deletedAt === undefined,
  ).length;
  return Math.max(1, n);
}

export function createRootPromoter({
  harness,
  projection,
  context,
}: {
  harness: Pick<Harness, "commit">;
  projection: Pick<ThreadProjection, "thread" | "threads">;
  context: Context;
}): RootPromoter {
  const lookup = (id: string) => projection.thread(id)?.doc;

  function promotable(
    rootId: string,
  ): (ThreadDoc & { repo: NonNullable<ThreadDoc["repo"]> }) | undefined {
    const doc = lookup(rootId);
    if (doc === undefined || doc.deletedAt !== undefined || doc.parentId !== null) return undefined;
    if (threadRole(doc, lookup) !== "plain_root") return undefined;
    // A chained root shares one worktree and branch with the rest of its chain (U6); its own
    // feature branch would split the chain (tree-roles FR-R2a).
    if (doc.chain !== undefined) return undefined;
    const repo = doc.repo;
    return repo === undefined ? undefined : { ...doc, repo };
  }

  return async (rootId) => {
    const first = promotable(rootId);
    if (first === undefined) return { kind: "unchanged" };
    return serialPerRepo(first.repo.path, async (): Promise<PromoteResult> => {
      // Again inside the chain: an earlier promotion of this root may have just finished.
      const root = promotable(rootId);
      if (root === undefined) return { kind: "unchanged" };
      const base = root.repo.baseBranch;
      const featureBranch = freeBranchName({
        threads: projection.threads(),
        repoPath: root.repo.path,
        title: root.title,
      });
      const gitProblem = await ensureGitBranch({
        cwd: root.repo.path,
        branch: featureBranch,
        base,
        context,
      });
      if (gitProblem !== null) return { kind: "failed", message: gitProblem };
      const check = await resolveRepo({ repoPath: root.repo.path, baseBranch: featureBranch });
      if (check.kind === "invalid") return { kind: "failed", message: check.message };
      const budget = launchBudget(liveNodes(projection.threads(), rootId));
      let promoted = false;
      await harness.commit(async (tx) => {
        const row = await tx.doc(ThreadDocs, rootId, root);
        if (row.lead === "head" || row.featureBranch !== undefined) return;
        row.lead = "head";
        row.featureBranch = featureBranch;
        row.featureBase = base;
        row.budget = budget;
        row.repo = check.repo;
        const conversationId = projection.thread(rootId)?.conversationId;
        if (conversationId !== undefined) {
          // Tree-roles FR-T3: the root's tools become the HEAD's in the same commit.
          await applyAgentFor(tx, conversationId, { ...agentRole(row, lookup) });
        }
        promoted = true;
      }, context);
      return promoted ? { kind: "promoted", featureBranch } : { kind: "unchanged" };
    });
  };
}
