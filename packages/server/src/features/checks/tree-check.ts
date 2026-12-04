/**
 * Tree workflow U5: one check worktree per tree, for gate reruns of Done nodes (the reopen ripple,
 * area and tree done regression checks, and the rerun after a base merge).
 *
 * - It is a scratch worktree (`runs/tools/scratch.ts`) at `<dataDir>/scratch/<rootId>/tree-check`,
 *   created on first use. Each run moves it to the commit under test; a move reinstalls only when
 *   a lockfile changed.
 * - Runs for one tree take a lock from moving the worktree until the last command ends, so two
 *   reruns at different commits never share it. Different trees run in parallel.
 * - Commands go through the shared check queue at `rerun` priority, behind running nodes' gates.
 * - It is removed at tree done.
 */
import type { Context } from "@earendil-works/chord/context";
import { type LandingLocks, createLandingLocks } from "@/features/feature-roots/merge/landing";
import type { ScratchWorktrees } from "@/features/runs/tools/scratch";
import type { CommitSha } from "@/lib/git/commit-sha";
import type { CheckQueue } from "./check-queue";
import { type GateRun, runGate } from "./gate";

/** The scratch segment under the tree's root id; thread ids never take this form. */
export const TREE_CHECK_SEGMENT = "tree-check";

export type TreeCheckTarget = {
  readonly repoPath: string;
  readonly rootId: string;
};

export type TreeCheck = {
  /** Runs `accept` in order at `commit`, stopping at the first that does not pass. */
  run(
    input: TreeCheckTarget & {
      readonly commit: CommitSha;
      readonly accept: readonly string[];
      readonly context: Context;
      readonly force?: boolean;
    },
  ): Promise<GateRun>;
  /** Removes the tree's check worktree (tree done). */
  remove(input: TreeCheckTarget, context: Context): Promise<void>;
};

export function createTreeCheck(input: {
  readonly worktrees: Pick<ScratchWorktrees, "ensure" | "remove">;
  readonly queue: Pick<CheckQueue, "run">;
  /** One lock per tree. A separate instance from the landing locks, so reruns never block a landing. */
  readonly locks?: LandingLocks;
}): TreeCheck {
  const locks = input.locks ?? createLandingLocks();
  const lockKey = (target: TreeCheckTarget) => ({
    repoPath: target.repoPath,
    branch: `${TREE_CHECK_SEGMENT}:${target.rootId}`,
  });

  return {
    run: ({ repoPath, rootId, commit, accept, context, force }) =>
      locks.hold(lockKey({ repoPath, rootId }), async () => {
        if (accept.length === 0) return { result: "none", failed: [], passed: [] };
        const ready = await input.worktrees.ensure(
          { repoPath, rootId, threadId: TREE_CHECK_SEGMENT, commit },
          context,
        );
        if (!ready.ok) {
          const [command = "check worktree"] = accept;
          return {
            result: "env",
            passed: [],
            failed: [
              {
                command,
                outcome: "env",
                exitCode: null,
                head: `The check worktree could not be prepared: ${ready.reason}`,
                logPath: "",
              },
            ],
          };
        }
        return runGate({
          accept,
          manual: 0,
          worktree: ready.path,
          queue: input.queue,
          priority: "rerun",
          context,
          ...(force === undefined ? {} : { force }),
        });
      }),
    async remove(target, context) {
      await locks.hold(lockKey(target), async () => {
        await input.worktrees.remove({ ...target, threadId: TREE_CHECK_SEGMENT }, context);
      });
    },
  };
}
