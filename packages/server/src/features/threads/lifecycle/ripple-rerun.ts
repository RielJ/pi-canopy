/**
 * Tree workflow U5, the reopen ripple: when a reopened blocker's fix lands on the tree branch, the
 * server reruns each Done dependent's gate at the tree tip before waking it.
 *
 * - `pass`: the dependent still works with the fix. It gets no input and stays Done.
 * - `fail`: the dependent is reopened with only the delta (`rippleText`): the blocker's new note
 *   and the first error lines. It calls `tree_sync` to get the fix.
 * - `skip`: no tree branch, no `accept` commands, or no check worktree. The cascade reopens the
 *   dependent with the merge message, as before U5.
 *
 * An `env` result (the command could not run) counts as `fail`: the node sees the lines and can
 * say so, which is cheaper than a silent pass.
 */
import type { Context } from "@earendil-works/chord/context";
import type { DocumentReader } from "@earendil-works/pi-durable";
import type { GateFailure } from "@pi-canopy/shared/gate/gate";
import type { Note } from "@pi-canopy/shared/journal/journal";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { TreeCheck } from "@/features/checks/tree-check";
import {
  type LandingTarget,
  branchTip,
  landingTargetOf,
} from "@/features/feature-roots/merge/landing";
import { readNote } from "@/features/journal/journal-store";
import { planBranchOf } from "@/features/plans/plan-docs";
import type { CommitSha } from "@/lib/git/commit-sha";

export type RippleVerdict =
  | { readonly kind: "skip" }
  | { readonly kind: "pass" }
  | { readonly kind: "fail"; readonly text: string };

/** The thread fields the ripple reads; a `ProjectedThread` in production. */
export type RippleThread = { readonly id: string; readonly doc: ThreadDoc };

/** Reruns a Done waiter's gate once its reopened `blockers` are Done again. */
export type RippleRerun = (
  waiter: RippleThread,
  blockers: readonly RippleThread[],
) => Promise<RippleVerdict>;

/** How many lines of a failing command's output the dependent gets. */
const HEAD_LINES = 20;

/** The delta a dependent whose rerun failed gets: what changed, and what broke. */
export function rippleText(input: {
  readonly blockers: readonly {
    readonly doc: Pick<ThreadDoc, "title">;
    readonly note: Pick<Note, "summary"> | undefined;
  }[];
  readonly failure: GateFailure;
}): string {
  const fixes = input.blockers.map(({ doc, note }) =>
    note === undefined ? `- "${doc.title}" was fixed.` : `- "${doc.title}": ${note.summary}`,
  );
  const head = input.failure.head.split("\n").slice(0, HEAD_LINES).join("\n").trim();
  return [
    `[A node you build on changed, and \`${input.failure.command}\` now fails]`,
    "",
    ...fixes,
    "",
    "`" + input.failure.command + "` at the tree's latest commit:",
    "```",
    head === "" ? "(no output)" : head,
    "```",
    "",
    "Call tree_sync to get the change, fix what broke, then call finish.",
  ].join("\n");
}

/** What the ripple reads from documents; {@link rippleReads} in production. */
export type RippleReads = {
  /** The waiter's plan `accept` commands; empty for a hand-made node. */
  readonly acceptOf: (waiter: RippleThread) => Promise<readonly string[]>;
  /** The note `finish` stored for a blocker. */
  readonly noteOf: (blocker: RippleThread) => Promise<Pick<Note, "summary"> | undefined>;
};

export function rippleReads(read: DocumentReader, context: Context): RippleReads {
  return {
    acceptOf: async (waiter) =>
      (await planBranchOf(read, { threadId: waiter.id, thread: waiter.doc }, context))?.accept ??
      [],
    noteOf: (blocker) => readNote(read, blocker.doc, context),
  };
}

export function createRippleRerun(input: {
  readonly reads: RippleReads;
  readonly projection: { thread(id: string): { readonly doc: ThreadDoc } | undefined };
  readonly treeCheck: Pick<TreeCheck, "run">;
  readonly context: Context;
  /** The tree branch's commit; `branchTip` in production. */
  readonly tipOf?: (target: LandingTarget) => Promise<CommitSha | undefined>;
}): RippleRerun {
  const tipOf = input.tipOf ?? ((target: LandingTarget) => branchTip(target));
  const { reads, context } = input;

  return async (waiter, blockers) => {
    const root = input.projection.thread(waiter.doc.rootId)?.doc;
    const target = landingTargetOf(waiter.doc, root);
    if (target === undefined) return { kind: "skip" };
    const accept = await reads.acceptOf(waiter);
    if (accept.length === 0) return { kind: "skip" };
    const commit = await tipOf(target);
    if (commit === undefined) return { kind: "skip" };
    const run = await input.treeCheck.run({
      repoPath: target.repoPath,
      rootId: waiter.doc.rootId,
      commit,
      accept,
      context,
    });
    // Nothing ran (no check worktree): wake the dependent as before rather than pass it unchecked.
    if (run.result === "none") return { kind: "skip" };
    const [failure] = run.failed;
    if (run.result === "pass" || failure === undefined) return { kind: "pass" };
    const notes = await Promise.all(
      blockers.map(async (blocker) => ({ doc: blocker.doc, note: await reads.noteOf(blocker) })),
    );
    return { kind: "fail", text: rippleText({ blockers: notes, failure }) };
  };
}
