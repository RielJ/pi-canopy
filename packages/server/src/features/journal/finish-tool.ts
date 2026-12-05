/**
 * `finish({ summary, contracts, decisions, gaps, verify })` (tree workflow K1a): a Build node ends
 * its work with its structured note. The server fills in the files changed since the build started
 * (committed, uncommitted and untracked) and those outside the node's plan `owns`, then stores the
 * note in one commit: as a journal `note` entry and as the thread's summary, which handoffs and
 * roll-ups already read. K1b: once the gate passed and the node landed (or the tree branch was
 * checked out, so it lands after Done), `done` sets Done and the run ends, with no completion turn.
 * Without a gate (no plan or no check queue), the completion turn still sets Done.
 *
 * K4: a node launched from a plan passes the code gate first (`checks/gate.ts`): its `accept`
 * commands run through the check queue, and the result is stored as `ThreadDoc.gate`. A failure the
 * node may still fix comes back as the tool result and stores no note; a pass, or a failure the
 * parent must decide, stores the note.
 *
 * Nodes have no `commit` tool (section 5): `finish` commits whatever the node left uncommitted, with
 * `--no-verify` as a WIP commit does (the gate checks the code, not a hook). It refuses while a
 * merge has unresolved files.
 *
 * Replay-safe: the entry id is the call id, so a rerun finds the stored entry and keeps it.
 */
import type { WriteSummaryHandler } from "@/features/threads/write-summary";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  FINISH_TOOL_NAME,
  FinishArgsSchema,
  type FinishResult,
  noteFrom,
  noteSummaryText,
} from "@pi-canopy/shared/journal/finish";
import type { GateRecord, ReviewRecord } from "@pi-canopy/shared/gate/gate";
import type { AcceptManual } from "@pi-canopy/shared/threads/accept";
import { reopenCount, type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import {
  CANOPY_NOTICE_KIND,
  type CanopyNoticeData,
} from "@pi-canopy/shared/threads/transcript-entries";
import { z } from "zod";
import type { CheckQueue } from "@/features/checks/check-queue";
import { gateFailureText, gateRecord, type Judge, runGate } from "@/features/checks/gate";
import { threadRole } from "@pi-canopy/shared/threads/thread-role";
import { type ReviewManual, splitBars, withReview } from "@/features/checks/manual-review";
import { readReviewDiff } from "@/features/checks/review-diff";
import type { GateProgressTracker } from "@/features/checks/gate-progress";
import { type TakeDigest, withDigest } from "./digest";
import { planBranchOf } from "@/features/plans/plan-docs";
import { git } from "@/features/threads/repo";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { appendJournalEntry, type JournalStore } from "./journal-store";
import {
  conflictLanding,
  conflictOwners,
  conflictText,
  conflictToParentText,
} from "./finish-landing";
import type { Git as StepGit } from "@/features/feature-roots/merge/feature-git";
import {
  type LandingLocks,
  type LandingTarget,
  landingTargetOf,
  landNode,
  mergeTip,
  stageResolved,
} from "@/features/feature-roots/merge/landing";
import type { LandingRecord } from "@pi-canopy/shared/gate/gate";
import { ownsWithGranted } from "@pi-canopy/shared/threads/plan-structure";

type GitRun = typeof git;

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(FinishArgsSchema, { io: "input" });
  return rest;
}

function failed(text: string) {
  return { output: [{ type: "text" as const, text }], isError: true };
}

function nulSeparated(stdout: string): string[] {
  return stdout.split("\0").filter((file) => file.length > 0);
}

/** Every path changed in `worktree` since `startSha`: committed, uncommitted and untracked. */
export async function filesChangedSince(
  input: { readonly worktree: string; readonly startSha: string },
  run: GitRun = git,
): Promise<string[] | undefined> {
  const tracked = await run(input.worktree, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    input.startSha,
    "--",
  ]);
  const untracked = await run(input.worktree, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (tracked.kind !== "ok" || untracked.kind !== "ok") return undefined;
  return [...new Set([...nulSeparated(tracked.stdout), ...nulSeparated(untracked.stdout)])];
}

const UNMERGED = /^(DD|AU|UD|UA|DU|AA|UU) /;

export type LeftoverCommit =
  | { readonly kind: "clean" }
  | { readonly kind: "committed" }
  | { readonly kind: "failed"; readonly message: string };

/** Commit every uncommitted change in `worktree`, if there is one. */
export async function commitLeftovers(
  input: { readonly worktree: string; readonly summary: string },
  run: GitRun = git,
): Promise<LeftoverCommit> {
  const status = await run(input.worktree, ["status", "--porcelain"]);
  if (status.kind !== "ok") return { kind: "failed", message: "git status failed." };
  const lines = status.stdout.split("\n").filter((line) => line.length > 0);
  if (lines.length === 0) return { kind: "clean" };
  if (lines.some((line) => UNMERGED.test(line))) {
    return {
      kind: "failed",
      message: "The worktree has unresolved merge conflicts. Resolve them first.",
    };
  }
  const added = await run(input.worktree, ["add", "--all"]);
  if (added.kind !== "ok") return { kind: "failed", message: "git add failed." };
  const subject = "Uncommitted changes at finish";
  const committed = await run(input.worktree, [
    "commit",
    "--no-verify",
    "--no-gpg-sign",
    "--quiet",
    "-m",
    subject,
    "-m",
    input.summary,
  ]);
  if (committed.kind !== "ok") {
    return {
      kind: "failed",
      message: "git commit failed. Commit your changes, then call finish again.",
    };
  }
  return { kind: "committed" };
}

/**
 * K8: the review of `bars` once the commands passed. No reviewer: no record, so the parent
 * judges. Only bars that need you: approved without a call. A failed call, or a diff git
 * could not produce: `error` without a call, so a broken tool never spends a fix round.
 */
async function reviewBars(input: {
  readonly bars: readonly AcceptManual[];
  readonly reviewer: ReviewManual | undefined;
  readonly threadId: string;
  readonly thread: ThreadDoc;
  readonly note: string;
  readonly worktree: string;
  readonly startSha: string;
  readonly run: GitRun;
}): Promise<ReviewRecord | undefined> {
  const { reviewable, needsYou } = splitBars(input.bars);
  if (reviewable.length === 0) return { verdict: "approve", feedback: "", needsYou };
  if (input.reviewer === undefined) return undefined;
  const diff = await readReviewDiff(
    {
      worktree: input.worktree,
      startSha: input.startSha,
      bars: reviewable,
      mentions: `${input.thread.brief ?? ""}\n${input.note}`,
    },
    input.run,
  );
  if (diff.kind === "failed") {
    return { verdict: "error", feedback: "git could not read the diff to review", needsYou };
  }
  try {
    const verdict = await input.reviewer({
      threadId: input.threadId,
      brief: input.thread.brief ?? "",
      note: input.note,
      bars: reviewable,
      diff: diff.diff,
    });
    return verdict.verdict === "fix"
      ? { verdict: "fix", feedback: verdict.feedback, needsYou }
      : { verdict: "approve", feedback: "", needsYou };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return { verdict: "error", feedback: message, needsYou };
  }
}

/** What `finish` says about a passed gate's review (K8). */
function reviewText(review: ReviewRecord | undefined): string {
  if (review === undefined) return "";
  const needsYou =
    review.needsYou.length === 0 ? "" : " The user signs off the bars marked needsYou.";
  switch (review.verdict) {
    case "approve":
      return ` A reviewer approved your manual bars.${needsYou}`;
    case "error":
      return ` The reviewer could not run, so your parent judges your manual bars.${needsYou}`;
    case "fix":
      return "";
  }
}

function signOffNotice(gate: GateRecord | undefined): CanopyNoticeData | undefined {
  const bars = gate?.review?.needsYou ?? [];
  if (gate?.result !== "pass" || bars.length === 0) return undefined;
  return {
    cause: "sign_off",
    text: `This node finished, and ${bars.length === 1 ? "one bar needs" : `${bars.length} bars need`} your sign-off.`,
    bars,
  };
}

export type FinishToolOptions = {
  readonly git?: GitRun;
  /** The check queue the gate runs `accept` through (K4). Without it, no gate runs. */
  readonly checks?: Pick<CheckQueue, "run">;
  readonly gateProgress?: Pick<GateProgressTracker, "reporter">;
  /** K8: the reviewer of `acceptManual` bars, read per call (it exists once models do). */
  readonly review?: () => ReviewManual | undefined;
  /** C3: the node's journal digest, at the tail of a gate fix. Absent: none. */
  readonly digest?: TakeDigest;
  /** U4a: land a feature tree's node on its tree branch. Absent: no landing (FR-M2 merges it). */
  readonly landing?: {
    readonly locks: LandingLocks;
    /** The journal the conflict text reads other nodes' notes from. */
    readonly journal?: () => Pick<JournalStore, "query"> | undefined;
    readonly git?: StepGit;
    /**
     * U4b: tree upkeep (base merge, cross-tree check) after a node landed on the tree branch.
     * Started in the background; `finish` does not wait for it.
     */
    readonly afterLanding?: (rootId: string) => void;
    /** Tree-roles O2: a worktree holding the parent branch that may move with the landing. */
    readonly inPlace?: (path: string) => boolean;
  };
  /**
   * K1b: sets Done once the gate passed and the node landed, read per call. Absent, or no gate:
   * the completion turn sets Done instead.
   */
  readonly done?: () => WriteSummaryHandler | undefined;
  readonly now?: () => number;
};

export function createFinishTool(options: FinishToolOptions = {}): ToolRegistration {
  const run = options.git ?? git;
  const now = options.now ?? Date.now;
  return defineTool({
    name: FINISH_TOOL_NAME,
    description:
      "Call once when your work is complete, committed and checked: store your note for the " +
      "other nodes of this tree. The server adds the files you changed.",
    parameters: parameters(),
    replay: "safe",
    execute: async (rawArgs, api, context) => {
      const args = FinishArgsSchema.safeParse(rawArgs);
      if (!args.success) return failed(z.prettifyError(args.error));
      const threadId = String(api.conversationId);
      const parsed = ThreadDocSchema.safeParse(await api.snapshot(ThreadDocs, threadId, context));
      const thread = parsed.success ? parsed.data : undefined;
      const build = thread?.build;
      if (thread === undefined || build === undefined) {
        return failed("finish works only in a Build node.");
      }
      if (thread.lifecycle !== "active") {
        return failed(`This node is ${thread.lifecycle}; finish works only while it is active.`);
      }
      const reopens = reopenCount(thread.verdicts);
      const requestId = build.requestId ?? build.startSha;
      const landingOptions = options.landing;
      const root = ThreadDocSchema.safeParse(
        await api.snapshot(ThreadDocs, thread.rootId, context),
      );
      const rootDoc = root.success ? root.data : undefined;
      const target: LandingTarget | undefined =
        landingOptions === undefined || rootDoc === undefined
          ? undefined
          : landingTargetOf(thread, rootDoc);
      // Tree-roles FR-P4: only a HEAD-led tree's Build node has a parent that judges it.
      const judge: Judge =
        threadRole(thread, (id) => (id === thread.rootId ? rootDoc : undefined)) === "feature_build"
          ? "parent"
          : "user";
      /** U4a: a conflict the node resolves, or the parent's landing record past the budget. */
      const onConflict = async (files: readonly string[], reason?: string) => {
        const record = conflictLanding({
          prior: thread.landing,
          requestId,
          branch: target?.branch ?? "",
          files,
          at: now(),
        });
        if (record.toParent) {
          await run(build.worktree, ["merge", "--abort"]);
          return { record, result: undefined };
        }
        await api.commit(async (tx) => {
          const row = await tx.doc(ThreadDocs, threadId, thread);
          if (row.lifecycle === "active") row.landing = record;
        }, context);
        const owners = await conflictOwners({
          journal: landingOptions?.journal?.(),
          rootId: thread.rootId,
          nodeId: threadId,
          files,
          title: async (id) => {
            const doc = ThreadDocSchema.safeParse(await api.snapshot(ThreadDocs, id, context));
            return doc.success ? doc.data.title : undefined;
          },
        });
        return { record, result: failed(conflictText(record, owners, reason)) };
      };
      let landing: LandingRecord | undefined;
      let mergedTip: string | undefined;
      const stepGit = landingOptions?.git === undefined ? {} : { git: landingOptions.git };
      if (target !== undefined) {
        // A merge left open by an earlier conflict: stage what the node resolved.
        const open = await stageResolved({ worktree: build.worktree, ...stepGit });
        if (open.kind !== "checked") {
          return failed(`Could not read the open merge: ${open.message}`);
        }
        if (open.unresolved.length > 0) {
          const conflict = await onConflict(open.unresolved);
          if (conflict.result !== undefined) return conflict.result;
          landing = conflict.record;
        }
      }
      const leftovers = await commitLeftovers(
        { worktree: build.worktree, summary: args.data.summary },
        run,
      );
      if (leftovers.kind === "failed") return failed(leftovers.message);
      const filesChanged = await filesChangedSince(
        { worktree: build.worktree, startSha: build.startSha },
        run,
      );
      if (filesChanged === undefined) {
        return failed("Could not read the worktree's changes with git. Try again.");
      }
      const branch = await planBranchOf(api, { threadId, thread }, context);
      const allOwns = ownsWithGranted({ planned: branch?.owns, granted: thread.ownsGranted });
      // No owns at all means no "outside owns" list, not "every file is outside".
      const owns = allOwns.length === 0 ? undefined : allOwns;
      const note = noteFrom({ args: args.data, filesChanged, owns });
      if (target !== undefined && landing === undefined) {
        const merged = await mergeTip({
          worktree: build.worktree,
          target,
          ...stepGit,
        });
        if (merged.kind === "conflict") {
          const conflict = await onConflict(merged.files, merged.reason);
          if (conflict.result !== undefined) return conflict.result;
          landing = conflict.record;
        } else if (merged.kind === "merged") {
          mergedTip = merged.tip;
        } else {
          return failed(`Could not merge the latest ${target.branch}: ${merged.message}`);
        }
      }
      const runCommands = async (prior: GateRecord | undefined) =>
        options.checks === undefined || branch === undefined
          ? undefined
          : gateRecord({
              run: await runGate({
                accept: branch.accept ?? [],
                manual: branch.acceptManual?.length ?? 0,
                worktree: build.worktree,
                queue: options.checks,
                context,
                ...(options.gateProgress === undefined
                  ? {}
                  : { progress: options.gateProgress.reporter(threadId) }),
                now,
              }),
              requestId,
              prior,
              reopens,
              filesOutsideOwns: note.filesOutsideOwns,
              manual: branch.acceptManual?.length ?? 0,
              at: now(),
            });
      // A conflict past the budget skips the gate: nothing lands, and the parent decides.
      const commands = landing === undefined ? await runCommands(thread.gate) : undefined;
      const review =
        commands?.result === "pass" && branch?.acceptManual !== undefined
          ? await reviewBars({
              bars: branch.acceptManual,
              reviewer: options.review?.(),
              threadId,
              thread,
              note: noteSummaryText(note),
              worktree: build.worktree,
              startSha: build.startSha,
              run,
            })
          : undefined;
      const reviewed = (record: GateRecord | undefined) =>
        record === undefined || review === undefined ? record : withReview(record, review, reopens);
      let gate = reviewed(commands);
      const gateFailure = async (failedGate: GateRecord) => {
        await api.commit(async (tx) => {
          const row = await tx.doc(ThreadDocs, threadId, thread);
          if (row.lifecycle === "active") row.gate = failedGate;
        }, context);
        const tail = (await options.digest?.(threadId)) ?? "";
        return {
          ...failed(withDigest(gateFailureText(failedGate, reopens, judge), tail)),
          details: { gate: failedGate },
        };
      };
      if (gate !== undefined && gate.result !== "pass" && !gate.toParent) {
        return gateFailure(gate);
      }
      if (
        target !== undefined &&
        mergedTip !== undefined &&
        landingOptions !== undefined &&
        (gate === undefined || gate.result === "pass")
      ) {
        const passed = gate;
        const landed = await landNode({
          worktree: build.worktree,
          target,
          mergedTip,
          locks: landingOptions.locks,
          ...(landingOptions.inPlace === undefined ? {} : { inPlace: landingOptions.inPlace }),
          regate: async () => {
            const rerun = reviewed(await runCommands(passed));
            return { ok: rerun === undefined || rerun.result === "pass", record: rerun };
          },
          ...stepGit,
        });
        const base = { requestId, branch: target.branch, conflicts: 0, files: [], at: now() };
        if (landed.kind === "landed") {
          landing = { ...base, sha: landed.sha, toParent: false };
          if (landed.regate !== undefined) gate = landed.regate;
        } else if (landed.kind === "checked_out") {
          landing = { ...base, toParent: false, skipped: true };
        } else if (landed.kind === "conflict") {
          const conflict = await onConflict(landed.files, landed.reason);
          if (conflict.result !== undefined) return conflict.result;
          landing = conflict.record;
        } else if (landed.kind === "regate_failed") {
          gate = landed.record;
          if (gate !== undefined && !gate.toParent) return gateFailure(gate);
        } else {
          return failed(`Could not land on ${target.branch}: ${landed.message}`);
        }
      }
      const stored = await api.commit(async (tx) => {
        const { entry } = await appendJournalEntry(tx, {
          id: `note/${threadId}/${api.callId}`,
          rootId: thread.rootId,
          nodeId: threadId,
          at: Date.now(),
          type: "note",
          note,
        });
        const row = await tx.doc(ThreadDocs, threadId, thread);
        if (entry.type === "note" && row.lifecycle === "active") {
          row.summary = noteSummaryText(entry.note);
          row.noteId = entry.id;
          // K2: this launch called finish, so its stop is not silent.
          if (row.build !== undefined && build.requestId !== undefined) {
            row.build.finishedFor = build.requestId;
          }
          if (gate !== undefined) row.gate = gate;
          if (landing !== undefined) row.landing = landing;
        }
        return entry.type === "note" ? entry.note : note;
      }, context);
      if (landing?.sha !== undefined && !landing.toParent) {
        landingOptions?.afterLanding?.(thread.rootId);
      }
      const signOff = signOffNotice(gate);
      if (signOff !== undefined) {
        const conversation = await api.conversation(api.conversationId, context);
        await api.commit(async (tx) => {
          await conversation?.submit(tx, {
            type: "write",
            entry: { kind: CANOPY_NOTICE_KIND, data: signOff },
          });
        }, context);
      }
      const outside =
        stored.filesOutsideOwns.length === 0
          ? ""
          : ` These changed files are outside the paths you own: ${stored.filesOutsideOwns.join(", ")}.`;
      const gateText =
        gate === undefined
          ? ""
          : gate.result === "pass"
            ? ` The gate passed.${reviewText(gate.review)}`
            : `\n${gateFailureText(gate, reopens, judge)}`;
      const landingText =
        landing === undefined
          ? ""
          : landing.toParent
            ? conflictToParentText(landing)
            : landing.skipped === true
              ? ` ${landing.branch} is checked out elsewhere, so your work lands after you are Done.`
              : landing.sha === undefined
                ? ""
                : ` Your work landed on ${landing.branch}.`;
      const done =
        gate?.result === "pass" && landing?.toParent !== true
          ? await options.done?.()?.({ threadId, summary: noteSummaryText(stored), api })
          : undefined;
      const doneText =
        done === undefined
          ? ""
          : done.ok
            ? " This node is Done."
            : ` Could not mark this node Done: ${done.message}`;
      return {
        ...(done?.ok === true ? { control: { terminate: true } } : {}),
        output: [
          {
            type: "text",
            text:
              `Note stored with ${stored.filesChanged.length} changed files.` +
              (leftovers.kind === "committed" ? " Your uncommitted changes were committed." : "") +
              outside +
              gateText +
              landingText +
              doneText,
          },
        ],
        details: { note: stored, ...(gate === undefined ? {} : { gate }) } satisfies FinishResult,
      };
    },
  });
}
