/**
 * Tree workflow U4b, tree upkeep after a landing on the tree branch (plan "Base and other trees"):
 *
 * - Base drift: merge the base branch in when `merge-tree` says it's clean, then queue the Done
 *   nodes' `accept` commands at low priority (U5 runs them). A conflict is recorded on the root
 *   and left for tree done.
 * - Overlap between trees: `merge-tree` of this tree's branch against every other live tree branch
 *   in the same repo, at most once per tree every {@link CROSS_TREE_INTERVAL_MS}. A conflict writes
 *   a `cross-tree` journal entry and a badge on both roots. Nothing is blocked; no model runs.
 *
 * Upkeep runs after `finish` returned, so a slow git never delays a node. Failures are logged.
 */
import type { JournalEntry } from "@pi-canopy/shared/journal/journal";
import type { TreeHealth } from "@pi-canopy/shared/threads/thread-doc";
import type { MergeCheck } from "@/features/build/history";
import type { BaseMerge } from "./base-drift";
import type { StepFailure } from "./feature-git";
import type { LandingTarget } from "./landing";

export const CROSS_TREE_INTERVAL_MS = 10 * 60 * 1000;

/** A live feature tree: not archived, with a tree branch in a repo. */
export type LiveTree = {
  readonly rootId: string;
  readonly target: LandingTarget;
  /** The branch the tree merges into; absent when unknown. */
  readonly base: string | undefined;
};

export type TreeUpkeepDeps = {
  readonly trees: () => readonly LiveTree[];
  readonly mergeBase: (
    tree: LiveTree & { readonly base: string },
  ) => Promise<BaseMerge | StepFailure>;
  readonly conflicts: (input: {
    readonly repoPath: string;
    readonly ours: string;
    readonly theirs: string;
  }) => Promise<MergeCheck>;
  /** Applies `update` to the root's `treeHealth` in one commit. */
  readonly recordHealth: (
    rootId: string,
    update: (health: TreeHealth | undefined) => TreeHealth | undefined,
  ) => Promise<void>;
  readonly journal: () => { append(entry: JournalEntry): Promise<unknown> } | undefined;
  /** Queue every Done node's `accept` commands at low priority against the new tree tip. */
  readonly queueReruns: (rootId: string) => void;
  readonly log: (message: string) => void;
  readonly now?: () => number;
};

export type TreeUpkeep = {
  /** Runs after a node landed on `rootId`'s tree branch. Never throws. */
  afterLanding(rootId: string): Promise<void>;
  /** Tree done: the cross-tree check once more, ignoring the throttle. Never throws. */
  atTreeDone(rootId: string): Promise<void>;
};

export function createTreeUpkeep(deps: TreeUpkeepDeps): TreeUpkeep {
  const now = deps.now ?? Date.now;
  const lastCrossTree = new Map<string, number>();

  async function baseDrift(tree: LiveTree): Promise<void> {
    const base = tree.base;
    if (base === undefined) return;
    const result = await deps.mergeBase({ ...tree, base });
    if (result.kind === "merged") {
      deps.queueReruns(tree.rootId);
      await deps.recordHealth(tree.rootId, (health) => withBaseConflict(health, undefined));
    } else if (result.kind === "up_to_date") {
      await deps.recordHealth(tree.rootId, (health) => withBaseConflict(health, undefined));
    } else if (result.kind === "conflict") {
      const record = { base, files: result.files.slice(0, 200), at: now() };
      await deps.recordHealth(tree.rootId, (health) => withBaseConflict(health, record));
    } else if (result.kind === "checked_out") {
      deps.log(
        `tree ${tree.rootId}: base not merged, ${tree.target.branch} is checked out at ${result.path}`,
      );
    } else {
      deps.log(`tree ${tree.rootId}: base merge ${result.kind}: ${result.message}`);
    }
  }

  async function crossTree(tree: LiveTree): Promise<void> {
    const others = deps
      .trees()
      .filter(
        (other) =>
          other.rootId !== tree.rootId &&
          other.target.repoPath === tree.target.repoPath &&
          other.target.branch !== tree.target.branch,
      );
    for (const other of others) {
      const check = await deps.conflicts({
        repoPath: tree.target.repoPath,
        ours: tree.target.branch,
        theirs: other.target.branch,
      });
      if (check.kind === "failed") {
        deps.log(
          `tree ${tree.rootId}: cross-tree check against ${other.rootId} failed: ${check.message}`,
        );
        continue;
      }
      const at = now();
      const files = check.kind === "conflicts" ? check.paths.slice(0, 200) : [];
      for (const [mine, theirs] of [
        [tree, other],
        [other, tree],
      ] as const) {
        const record = files.length === 0 ? undefined : { otherRootId: theirs.rootId, files, at };
        await deps.recordHealth(mine.rootId, (health) =>
          withCrossTree(health, theirs.rootId, record),
        );
        if (record === undefined) continue;
        await deps.journal()?.append({
          id: `cross-tree/${theirs.rootId}/${at}`,
          rootId: mine.rootId,
          at,
          type: "cross-tree",
          otherRootId: theirs.rootId,
          paths: files,
          text: crossTreeText(theirs.target.branch, files),
        });
      }
    }
  }

  const live = (rootId: string) => deps.trees().find((tree) => tree.rootId === rootId);

  async function safely(rootId: string, step: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      deps.log(
        `tree ${rootId}: ${step} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    async afterLanding(rootId) {
      const tree = live(rootId);
      if (tree === undefined) return;
      await safely(rootId, "base merge", () => baseDrift(tree));
      const last = lastCrossTree.get(rootId);
      const at = now();
      if (last !== undefined && at - last < CROSS_TREE_INTERVAL_MS) return;
      lastCrossTree.set(rootId, at);
      await safely(rootId, "cross-tree check", () => crossTree(tree));
    },
    async atTreeDone(rootId) {
      const tree = live(rootId);
      if (tree === undefined) return;
      lastCrossTree.set(rootId, now());
      await safely(rootId, "cross-tree check", () => crossTree(tree));
    },
  };
}

function crossTreeText(otherBranch: string, files: readonly string[]): string {
  const shown = files.slice(0, 5).join(", ");
  const more = files.length > 5 ? ` and ${files.length - 5} more` : "";
  return `Merging ${otherBranch} with this tree would conflict in ${shown}${more}. Nothing is blocked.`.slice(
    0,
    400,
  );
}

/** `treeHealth` with the base conflict set or cleared; undefined when nothing is left. */
export function withBaseConflict(
  health: TreeHealth | undefined,
  conflict: TreeHealth["baseConflict"],
): TreeHealth | undefined {
  const { baseConflict: _dropped, ...rest } = health ?? {};
  return compact(conflict === undefined ? rest : { ...rest, baseConflict: conflict });
}

/** `treeHealth` with the warning about `otherRootId` replaced or cleared. */
export function withCrossTree(
  health: TreeHealth | undefined,
  otherRootId: string,
  warning: NonNullable<TreeHealth["crossTree"]>[number] | undefined,
): TreeHealth | undefined {
  const kept = (health?.crossTree ?? []).filter((each) => each.otherRootId !== otherRootId);
  const crossTree = warning === undefined ? kept : [...kept, warning];
  const { crossTree: _dropped, ...rest } = health ?? {};
  return compact(crossTree.length === 0 ? rest : { ...rest, crossTree });
}

function compact(health: TreeHealth): TreeHealth | undefined {
  return health.baseConflict === undefined && health.crossTree === undefined ? undefined : health;
}
