/**
 * Lands a done build child on the branch of the nearest ancestor that owns a worktree. Below a head
 * without one there is no such branch: only a graft may move the tree's base branch, so the child
 * keeps its work on its own.
 *
 * The project's saved checks run first (`landing-checks.ts`), and a failure keeps the child open. A
 * project without saved checks lands at once. The full tests run only for a lead, on the combined work
 * of the nodes below it.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { CheckCommands } from "@pi-canopy/shared/project-setup/project-setup";
import type { CommandFailure } from "@/features/previews/run-command";
import { createKeyedLock } from "@/lib/keyed-lock";
import type { ReadFiles } from "../reads/read-files";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { type NodeFolders, ownWorktree } from "../sessions/node-folders";
import type { Snapshots } from "../snapshots/turn-snapshots";
import { commitsSince } from "../worktrees/worktree-git";
import type { Worktrees } from "../worktrees/worktrees";
import type { CheckRecords } from "./check-records";
import type { CheckVerdict, LandingChecks } from "./landing-checks";
import { commitWork, landBranch } from "./landing-git";

export type ChildLandResult =
  /** The child has no work of its own to land. */
  | { readonly kind: "nothing" }
  /**
   * `isNew`: the branch above it moved, so there was work to land. `note` tells its parent which
   * checks did not pass, or did not run.
   */
  | { readonly kind: "landed"; readonly isNew: boolean; readonly note?: string }
  /** The child is done and its work stays on its branch; `note` tells its parent why. */
  | { readonly kind: "kept"; readonly note: string }
  | { readonly kind: "conflict"; readonly files: readonly string[] }
  /** The project's checks fail on its work, which did not land. */
  | { readonly kind: "unfit"; readonly failures: readonly CommandFailure[] }
  /** The child changed or the server stops while its checks ran. Nothing landed. */
  | { readonly kind: "stopped" }
  | { readonly kind: "failed"; readonly message: string };

export interface ChildLanding {
  /** Changes git only, no thread's lifecycle. Safe to run again after any result. */
  land(
    child: ThreadRecord,
    options: {
      /** False once the child changed, so that this work must not land. Checks take minutes. */
      readonly isCurrent: () => boolean;
      /** False: the user said it is done. */
      readonly runsChecks: boolean;
    },
  ): Promise<ChildLandResult>;
  /** Stops the child's checks. None starts until the function it answers is called. */
  pauseChecks(threadId: ThreadId): () => void;
  /** Stops the checks that run. */
  stop(): void;
}

/** The outputs matched, but a check that does not print what it found shows no new error. */
const MAY_HIDE =
  "Its output shows nothing new, but a check that does not name what it found can hide an error of this node.";

const hasCommands = (commands: CheckCommands): boolean =>
  Object.values(commands).some((command) => command !== undefined);

export function createChildLanding({
  records,
  worktrees,
  folders,
  reads,
  snapshots,
  checksOf,
  checks,
  checkRecords,
}: {
  records: Pick<ThreadRecords, "getTree" | "listThreads">;
  worktrees: Pick<Worktrees, "checkOut" | "ensure" | "touch">;
  folders: Pick<NodeFolders, "above">;
  reads: Pick<ReadFiles, "moved">;
  snapshots: Pick<Snapshots, "settled" | "landed">;
  /** The saved check commands of the project at `repoPath`. */
  checksOf: (repoPath: string) => CheckCommands | undefined;
  checks: LandingChecks;
  checkRecords: Pick<CheckRecords, "isForced">;
}): ChildLanding {
  const lock = createKeyedLock();
  /** Whether it holds the finished work of a node below it. */
  const isLead = ({ id, treeId }: ThreadRecord): boolean =>
    records
      .listThreads({ treeId, archived: true })
      .some(
        ({ parentId, mode, lifecycle }) =>
          parentId === id && mode === "build" && lifecycle === "completed",
      );
  return {
    pauseChecks: (threadId) => checks.pause(threadId),
    stop: () => checks.stop(),
    async land(child, { isCurrent, runsChecks }) {
      if (ownWorktree(child) !== "edit") return { kind: "nothing" };
      const tree = records.getTree(child.treeId);
      if (tree === undefined) return { kind: "failed", message: `No tree ${child.treeId}.` };
      // Landing commits and merges in the child's folder: the end of its last turn comes first.
      await snapshots.settled(child.id);
      const above = await folders.above(child);
      if (!above.ok) return { kind: "failed", message: above.error };
      const target = above.value;
      const own = await worktrees.ensure({
        threadId: child.id,
        kind: "edit",
        base: target?.branch ?? undefined,
      });
      if (own.kind === "failed") return own;
      const message = `canopy: ${child.title}`;

      if (target === undefined || target.branch === null) {
        const committed = await commitWork({ worktree: own.path, message });
        if (committed.kind !== "committed") return committed;
        const ahead = await commitsSince(own.path, own.record.baseSha);
        if (ahead.kind === "failed") return ahead;
        if (ahead.count === 0) return { kind: "nothing" };
        return {
          kind: "kept",
          note:
            `Its work is on branch \`${own.branch}\`. Canopy did not merge it: no node above it ` +
            "has a branch of its own.",
        };
      }

      const { test, ...quick } = checksOf(tree.repo.path) ?? {};
      const commands = test !== undefined && isLead(child) ? { ...quick, test } : quick;
      const isForced =
        child.reportedAt !== null && checkRecords.isForced(child.id, child.reportedAt);
      const isChecked = hasCommands(commands) && runsChecks && !isForced;
      const seen: { verdict?: CheckVerdict; isNew: boolean } = { isNew: false };
      const landed = await landBranch({
        worktree: own.path,
        target: { repoPath: tree.repo.path, branch: target.branch, ownerPath: target.path },
        message,
        lock,
        ...(isChecked
          ? {
              check: async ({ sha, tip }) => {
                seen.verdict = await checks.check({
                  child,
                  commands,
                  worktree: own.path,
                  sha,
                  without: (signal) =>
                    worktrees.checkOut({ threadId: child.id, commit: tip, signal }),
                  isCurrent,
                });
                return seen.verdict.kind === "passed";
              },
            }
          : {}),
        onMove: (move) => {
          const { files } = move;
          if (move.branch === "child") {
            reads.moved({ ownerId: child.id, files });
            return;
          }
          seen.isNew = true;
          snapshots.landed(target.threadId, { from: move.from, to: move.to });
          reads.moved({ ownerId: target.threadId, files, landedBy: child.id });
        },
      });
      const failing =
        seen.verdict?.kind === "passed"
          ? seen.verdict.alreadyFailing.map((command) => `\`${command}\``).join(" and ")
          : "";
      switch (landed.kind) {
        case "landed":
          // The files canopy just wrote there are not a person's edits.
          worktrees.touch(target.threadId);
          if (failing !== "") {
            return {
              kind: "landed",
              isNew: seen.isNew,
              note:
                `Its work is merged although ${failing} fails on it: that already ` +
                `failed on \`${target.branch}\` before. ${MAY_HIDE}`,
            };
          }
          return !runsChecks && hasCommands(commands)
            ? {
                kind: "landed",
                isNew: seen.isNew,
                note: "The user marked it done, so its work was merged without the project's checks.",
              }
            : { kind: "landed", isNew: seen.isNew };
        case "held":
          return seen.verdict?.kind === "failed"
            ? { kind: "unfit", failures: seen.verdict.failures }
            : { kind: "stopped" };
        case "checked_out":
          return {
            kind: "kept",
            note:
              `Its work is on branch \`${own.branch}\` and is not on \`${target.branch}\` yet: ` +
              (landed.dirty
                ? `\`${landed.path}\` has uncommitted changes. Commit them, then run `
                : `that branch is checked out in \`${landed.path}\`. Commit what is there, then run `) +
              `\`git merge ${own.branch}\` in that folder.` +
              (failing === ""
                ? ""
                : ` ${failing} fails on it: that already failed on \`${target.branch}\` before. ${MAY_HIDE}`),
          };
        case "conflict":
        case "failed":
          return landed;
        default: {
          const _exhaustive: never = landed;
          return _exhaustive;
        }
      }
    },
  };
}
