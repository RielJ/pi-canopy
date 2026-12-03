/**
 * Multi-tree Grow FR-W5 to FR-W7: release a tree that waits for other trees (`waitsOn`).
 *
 * After every projection change (and once at boot) the watcher looks at each live root with
 * `waitsOn`. When every root it waits for has `mergeState: "merged"`, it moves the waiting tree's
 * feature branch to the base branch tip, then clears `waitsOn` and records `released` in one
 * commit. The auto-start watcher then starts the tree's nodes, which kept `autoStart`.
 *
 * The branch moves only when it has no commits of its own (it is an ancestor of base). Nothing ran
 * in a waiting tree, so it has none unless someone committed by hand; then the tree stays waiting
 * and the driver hears `release_failed`. A blocker that was closed or deleted never merges: the
 * tree stays waiting and the driver hears `blocked`.
 *
 * Safe to repeat: a released root has no `waitsOn`, and the commit re-reads the row.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { TreeMilestoneEvent } from "@pi-canopy/shared/threads/transcript-entries";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { Logger } from "pino";
import { featureBaseOf } from "@/features/feature-roots/feature-base";
import {
  defaultGit,
  type Git,
  guarded,
  must,
  noExit,
  worktrees,
} from "@/features/feature-roots/merge/feature-git";
import { describeFailure } from "@/features/build/git";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ThreadProjection } from "@/features/threads/views/projection";

/** The projection fields the watcher reads; any `ThreadProjection` fits. */
type Row = { readonly id: string; readonly doc: ThreadDoc };
export type ReleaseProjection = {
  ready(): Promise<void>;
  thread(id: string): Row | undefined;
  threads(): readonly Row[];
  subscribe(listener: () => void): () => void;
};

/**
 * The commit of a release: clears `waitsOn` and records `released`, re-reading the row. False when
 * another pass got there first.
 */
export type ReleaseCommit = (rootId: string) => Promise<boolean>;

export function releaseCommit({
  harness,
  projection,
  context,
  now = Date.now,
}: {
  harness: Pick<Harness, "commit">;
  projection: Pick<ThreadProjection, "thread">;
  context: Context;
  now?: () => number;
}): ReleaseCommit {
  return async (rootId) => {
    const seed = projection.thread(rootId)?.doc;
    if (seed === undefined) return false;
    return harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, rootId, seed);
      if (row.waitsOn === undefined) return false;
      delete row.waitsOn;
      row.released = { at: now() };
      return true;
    }, context);
  };
}

/** What the release tells the driver (T5 writes these as milestones). */
export type ReleaseMilestone = {
  readonly rootId: string;
  readonly event: Extract<TreeMilestoneEvent, "released" | "blocked" | "release_failed">;
  /** `blocked`: the closed or deleted blockers. `release_failed`: why. */
  readonly blockers?: readonly { readonly rootId: string; readonly title: string }[];
  readonly reason?: string;
};

export type BranchMove =
  | { readonly kind: "moved" }
  | { readonly kind: "own_commits" }
  | { readonly kind: "failed"; readonly message: string };

/**
 * Move `branch` to `base`'s tip when `branch` has no commits of its own. A branch checked out in a
 * worktree moves by `merge --ff-only` there, so the worktree follows; otherwise by `update-ref`.
 */
export async function moveBranchToBase({
  git,
  repoPath,
  branch,
  base,
}: {
  git: Git;
  repoPath: string;
  branch: string;
  base: string;
}): Promise<BranchMove> {
  const ancestorArgs = [
    "merge-base",
    "--is-ancestor",
    `refs/heads/${branch}`,
    `refs/heads/${base}`,
  ];
  const ancestor = await git(repoPath, ancestorArgs);
  if (ancestor.kind === "failed")
    return { kind: "failed", message: noExit(ancestorArgs, ancestor).message };
  if (ancestor.kind === "exit") {
    if (ancestor.exitCode === 1) return { kind: "own_commits" };
    return { kind: "failed", message: describeFailure(ancestorArgs, ancestor) };
  }
  const moved = await guarded(async (): Promise<"moved"> => {
    const checkout = (await worktrees(git, repoPath)).find((wt) => wt.branch === branch);
    if (checkout !== undefined) {
      await must(git, checkout.path, ["merge", "--ff-only", `refs/heads/${base}`]);
      return "moved";
    }
    const tip = (await must(git, repoPath, ["rev-parse", `refs/heads/${base}^{commit}`])).trim();
    const old = (await must(git, repoPath, ["rev-parse", `refs/heads/${branch}^{commit}`])).trim();
    if (tip !== old) await must(git, repoPath, ["update-ref", `refs/heads/${branch}`, tip, old]);
    return "moved";
  });
  return moved === "moved" ? { kind: "moved" } : { kind: "failed", message: moved.message };
}

type Blockers =
  | { readonly kind: "merged" }
  | { readonly kind: "pending" }
  | { readonly kind: "blocked"; readonly gone: { rootId: string; title: string }[] };

function blockersOf(
  projection: Pick<ReleaseProjection, "thread">,
  waitsOn: readonly string[],
): Blockers {
  const gone: { rootId: string; title: string }[] = [];
  let pending = false;
  for (const rootId of waitsOn) {
    const doc = projection.thread(rootId)?.doc;
    if (doc?.mergeState === "merged") continue;
    if (doc === undefined || doc.deletedAt !== undefined || doc.closed !== undefined) {
      gone.push({ rootId, title: doc?.title ?? rootId });
    } else {
      pending = true;
    }
  }
  if (gone.length > 0) return { kind: "blocked", gone };
  return pending ? { kind: "pending" } : { kind: "merged" };
}

function isWaiting(doc: ThreadDoc): boolean {
  return (
    doc.kind === "head" &&
    doc.deletedAt === undefined &&
    doc.closed === undefined &&
    doc.waitsOn !== undefined &&
    doc.waitsOn.length > 0
  );
}

export function watchTreeReleases({
  projection,
  commit,
  milestone = async () => {},
  git = defaultGit(),
  log,
}: {
  projection: ReleaseProjection;
  commit: ReleaseCommit;
  milestone?: (input: ReleaseMilestone) => Promise<void>;
  git?: Git;
  log: Pick<Logger, "info" | "warn" | "error">;
}): { stop(): void; settled(): Promise<void> } {
  let stopped = false;
  let passQueued = false;
  let pass: Promise<void> = Promise.resolve();
  /** Reported per root and cause, so a pass after every change does not repeat the git work. */
  const reported = new Set<string>();

  async function tell(key: string, input: ReleaseMilestone): Promise<void> {
    if (reported.has(key)) return;
    reported.add(key);
    await milestone(input);
  }

  async function release(root: Row): Promise<void> {
    const { doc } = root;
    const waitsOn = doc.waitsOn ?? [];
    const blockers = blockersOf(projection, waitsOn);
    if (blockers.kind === "pending") return;
    if (blockers.kind === "blocked") {
      const key = `blocked:${root.id}:${blockers.gone.map((b) => b.rootId).join(",")}`;
      await tell(key, { rootId: root.id, event: "blocked", blockers: blockers.gone });
      return;
    }
    const base = featureBaseOf(doc, (id) => projection.thread(id)?.doc);
    const repoPath = doc.repo?.path;
    if (base === undefined || repoPath === undefined || doc.featureBranch === undefined) {
      const reason = "the tree has no feature branch, base branch or repo";
      await tell(`failed:${root.id}:config`, { rootId: root.id, event: "release_failed", reason });
      return;
    }
    const move = await moveBranchToBase({ git, repoPath, branch: doc.featureBranch, base });
    if (move.kind !== "moved") {
      const reason =
        move.kind === "own_commits"
          ? `${doc.featureBranch} has commits of its own, so it was not moved to ${base}`
          : move.message;
      log.warn({ rootId: root.id, reason }, "tree release failed");
      await tell(`failed:${root.id}:${move.kind}`, {
        rootId: root.id,
        event: "release_failed",
        reason,
      });
      return;
    }
    if (!(await commit(root.id))) return;
    log.info({ rootId: root.id, base }, "released a waiting tree");
    await tell(`released:${root.id}`, { rootId: root.id, event: "released" });
  }

  async function check(): Promise<void> {
    for (const thread of projection.threads()) {
      if (stopped) return;
      if (!isWaiting(thread.doc)) continue;
      try {
        await release(thread);
      } catch (err: unknown) {
        log.error({ err, rootId: thread.id }, "tree release check failed");
      }
    }
  }

  /** One pass at a time; changes during a pass queue one more pass, not one per change. */
  function schedule(): void {
    if (stopped || passQueued) return;
    passQueued = true;
    pass = pass.then(async () => {
      passQueued = false;
      await projection.ready();
      await check();
    });
  }

  const unsubscribe = projection.subscribe(() => schedule());
  schedule();
  return {
    stop() {
      stopped = true;
      unsubscribe();
    },
    settled: () => pass,
  };
}
