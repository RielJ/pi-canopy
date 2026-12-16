/**
 * A pi build child lands on its parent's branch when it is done (option1-rewrite.md slice 39). It
 * reuses the thread trees' landing steps (`feature-roots/merge/landing.ts`): commit what the child
 * left uncommitted, merge the parent branch's tip into the child's worktree, then move the parent
 * branch to the child's commit under the branch's lock.
 *
 * - `landed`: the parent branch holds the child's work; the child may settle.
 * - `conflict`: the merge stopped mid-way in the child's worktree. The child gets a note naming
 *   the files and stays started; its next idle lands again.
 * - `checked_out`: the parent branch is checked out with changes in another folder (the HEAD's own
 *   checkout). Nothing moved; the parent is told to merge the child's branch itself.
 * - `skipped`: the child has no worktree of its own (a Discuss child, or a tree with no git).
 *
 * No gate runs yet, so a moved tip lands without a regate.
 */
import { DEFAULT_MERGE_IDENTITY, type GitIdentity } from "@/features/build/worktrees";
import {
  defaultGit,
  type Git,
  guarded,
  identityEnv,
  must,
  type StepFailure,
} from "@/features/feature-roots/merge/feature-git";
import {
  type LandingLocks,
  type LandingTarget,
  landNode,
  mergeTip,
} from "@/features/feature-roots/merge/landing";
import type { TreeStore } from "@/features/engine/ports/tree-store";
import { gitKey, PiGitDocs } from "./node-git";

export type PiLanding =
  | { readonly kind: "landed"; readonly sha: string; readonly target: LandingTarget }
  | { readonly kind: "conflict"; readonly files: readonly string[]; readonly target: LandingTarget }
  | {
      readonly kind: "checked_out";
      readonly path: string;
      readonly branch: string;
      readonly target: LandingTarget;
    }
  | { readonly kind: "skipped" }
  | StepFailure;

export interface LandPiChildInput {
  readonly store: TreeStore;
  readonly nodeId: string;
  readonly locks: LandingLocks;
  /** The parent's folder: a clean checkout of the parent branch there moves with it. */
  readonly parentCwd?: string;
  readonly identity?: GitIdentity;
  readonly git?: Git;
}

export async function landPiChild(input: LandPiChildInput): Promise<PiLanding> {
  const { store, nodeId, locks } = input;
  const node = await store.node(nodeId);
  if (node === undefined) return { kind: "skipped" };
  const own = await store.read(PiGitDocs, gitKey(node.treeId, nodeId));
  if (own?.worktree === undefined) return { kind: "skipped" };
  const worktree = own.worktree.path;
  const target: LandingTarget = { repoPath: own.repoPath, branch: own.worktree.base };
  const git = input.git ?? defaultGit();
  const identity = input.identity ?? DEFAULT_MERGE_IDENTITY;

  const committed = await commitLeftovers({ git, worktree, identity, title: node.title });
  if (committed !== undefined) return committed;
  const merged = await mergeTip({ worktree, target, identity, git });
  if (merged.kind === "conflict") return { kind: "conflict", files: merged.files, target };
  if (merged.kind !== "merged") return merged;
  const landed = await landNode({
    worktree,
    target,
    mergedTip: merged.tip,
    locks,
    regate: () => Promise.resolve({ ok: true, record: undefined }),
    identity,
    git,
    ...(input.parentCwd === undefined ? {} : { inPlace: (path) => path === input.parentCwd }),
  });
  switch (landed.kind) {
    case "landed":
      return { kind: "landed", sha: landed.sha, target };
    case "conflict":
      return { kind: "conflict", files: landed.files, target };
    case "checked_out":
      return { kind: "checked_out", path: landed.path, branch: own.branch, target };
    case "regate_failed":
      return { kind: "failed", message: "the regate refused" };
    default:
      return landed;
  }
}

/** Commits whatever the child left in its worktree, so its branch holds all of its work. */
async function commitLeftovers(input: {
  readonly git: Git;
  readonly worktree: string;
  readonly identity: GitIdentity;
  readonly title: string;
}): Promise<StepFailure | undefined> {
  const { git, worktree, identity } = input;
  const result = await guarded(async () => {
    const status = await must(git, worktree, ["status", "--porcelain"]);
    if (status.trim() === "") return "clean" as const;
    // A merge the child left half-resolved is the landing's to finish (mergeTip concludes it).
    const merging = await git(worktree, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]);
    if (merging.kind === "ok") return "clean" as const;
    await must(git, worktree, ["add", "--all"]);
    await must(
      git,
      worktree,
      ["commit", "--no-verify", "--no-gpg-sign", "-m", `canopy: ${input.title}`],
      identityEnv(identity),
    );
    return "committed" as const;
  });
  return typeof result === "string" ? undefined : result;
}

/**
 * The `land` step of `settleWhenQuiet`: lands the child and queues the note its outcome calls for.
 * A conflict holds the child; a git failure holds it too, so the next idle tries again.
 */
export async function landAndNotify(
  input: LandPiChildInput & {
    readonly now: () => number;
    readonly onFailure: (failure: StepFailure) => void;
  },
): Promise<"go" | "hold"> {
  const { store, nodeId, now } = input;
  const landing = await landPiChild(input);
  switch (landing.kind) {
    case "landed":
    case "skipped":
      return "go";
    case "conflict":
      await store.transact((tx) =>
        tx.send({
          nodeId,
          requestId: `land-conflict:${nodeId}:${now()}`,
          kind: "prompt",
          text: conflictNote(landing.target, landing.files),
          whenBusy: "followUp",
        }),
      );
      return "hold";
    case "checked_out": {
      const node = await store.node(nodeId);
      if (node?.parentId !== undefined) {
        const { parentId } = node;
        await store.transact((tx) =>
          tx.send({
            nodeId: parentId,
            requestId: `land-checked-out:${nodeId}`,
            kind: "prompt",
            text: checkedOutNote({ title: node.title, ...landing }),
            whenBusy: "followUp",
          }),
        );
      }
      return "go";
    }
    default:
      input.onFailure(landing);
      return "hold";
  }
}

/** The note a child gets when its landing conflicts. */
export function conflictNote(target: LandingTarget, files: readonly string[]): string {
  return (
    `Merging ${target.branch} into your worktree conflicts in: ${files.join(", ")}. ` +
    "Resolve the conflict markers in those files and commit the merge. When you stop, your " +
    `branch lands on ${target.branch} again.`
  );
}

/** The note a parent gets when its branch is checked out with changes, so a child cannot land. */
export function checkedOutNote(input: {
  readonly title: string;
  readonly branch: string;
  readonly target: LandingTarget;
  readonly path: string;
}): string {
  return (
    `"${input.title}" is done on branch ${input.branch}, but it could not land on ` +
    `${input.target.branch}: that branch is checked out with uncommitted changes in ` +
    `${input.path}. Commit your changes there, then run \`git merge ${input.branch}\`.`
  );
}
