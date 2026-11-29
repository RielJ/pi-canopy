/**
 * Tree-roles §4.4: a Discuss node's edits land when its run ends.
 *
 * - FR-DE5: the server commits what the node left uncommitted, merges the landing target's tip
 *   into the edit worktree, runs the quick checks (FR-DE7) through the check queue, and lands the
 *   edit branch under the target's landing lock (`landNode`, the same step a Build `finish` uses).
 * - FR-DE6: failed checks or a conflict land nothing. The node gets one automatic turn with the
 *   output, unless its tree reached its budget. A second failure stops: the node needs you.
 * - O2: a target branch checked out by a running node's worktree is not moved. The edits wait and
 *   land at the next run end in the project.
 * - A feature HEAD edits its feature branch in place (FR-R6): its commit is the landing.
 */
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import {
  CANOPY_NOTICE_KIND,
  type CanopyNoticeData,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { Logger } from "pino";
import type { CheckQueue, CheckResult } from "@/features/checks/check-queue";
import type { GateProgress } from "@/features/checks/gate";
import { runGit } from "@/features/build/git";
import { DEFAULT_MERGE_IDENTITY } from "@/features/build/worktrees";
import { identityEnv } from "@/features/feature-roots/merge/feature-git";
import {
  branchTip,
  type LandingLocks,
  type LandingTarget,
  landNode,
  mergeTip,
  stageResolved,
} from "@/features/feature-roots/merge/landing";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { budgetPausedOf } from "@/features/threads/views/views";
import { createKeyedLock } from "@/lib/keyed-lock";
import type { DiscussEditRecord } from "./edit-worktree";
import { type QuickCheck, readQuickChecks } from "./quick-checks";

/** The request id prefix of the FR-DE6 automatic turn. */
export const EDIT_RETRY_REQUEST_PREFIX = "canopy-discuss-edit-retry:";

export type EditLandingDeps = {
  readonly harness: Pick<Harness, "commit" | "conversation">;
  readonly projection: Pick<ThreadProjection, "thread" | "threads">;
  readonly checks: Pick<CheckQueue, "run">;
  readonly locks: LandingLocks;
  /** Tree-roles O2: a worktree holding the target branch that may move with the landing. */
  readonly inPlace: (path: string) => boolean;
  /** Default: the worktree's `typecheck` and `lint` scripts. */
  readonly quickChecks?: (worktree: string) => Promise<readonly QuickCheck[]>;
  /** Shows Checking / Checks queued on the node while the quick checks run. */
  readonly progress?: (threadId: string) => (state: GateProgress | null) => void;
  /** Tree upkeep after a landing, as after a Build node's (U4b). */
  readonly afterLanding?: (rootId: string) => void;
  readonly log: Pick<Logger, "warn">;
  readonly context: Context;
};

export type EditLanding = {
  /** Lands `threadId`'s edits, then retries every landing that waits on a checked-out branch. */
  runEnded(threadId: string): Promise<void>;
};

/** The FR-DE6 and O2 state stored on the node; a missing field is cleared. */
type Flags = {
  readonly retried?: boolean | undefined;
  readonly blocked?: string | undefined;
  readonly waiting?: boolean | undefined;
};

type Checked =
  | { readonly ok: true; readonly ran: number }
  | { readonly ok: false; readonly text: string };

type Outcome =
  | { readonly kind: "nothing" }
  | { readonly kind: "landed"; readonly sha: string; readonly checks: number }
  | { readonly kind: "waiting"; readonly path: string }
  /** Checks failed or the merge conflicted: `text` is what the node reads. */
  | { readonly kind: "stopped"; readonly text: string }
  | { readonly kind: "failed"; readonly message: string };

function checkFailureText(result: CheckResult): string {
  const exit = result.exitCode === null ? "did not finish" : `exited with ${result.exitCode}`;
  const more =
    result.moreLines > 0 ? `\n… ${result.moreLines} more lines in ${result.logPath}` : "";
  return `\`${result.command}\` ${exit}:\n\n${result.head}${more}`;
}

function conflictText(target: string, files: readonly string[]): string {
  return (
    `Merging the latest ${target} into your edits conflicted in:\n` +
    files.map((file) => `- ${file}`).join("\n") +
    "\nResolve the conflict markers in these files. The merge stays open in your worktree."
  );
}

async function headSha(worktree: string, context: Context): Promise<string | undefined> {
  const head = await runGit({ cwd: worktree, args: ["rev-parse", "HEAD"], context });
  return head.kind === "ok" ? head.stdout.trim() : undefined;
}

/** Commits everything left in `worktree`; concludes a merge whose conflicts were resolved. */
async function commitEdits(
  worktree: string,
  title: string,
  context: Context,
): Promise<string | undefined> {
  const status = await runGit({ cwd: worktree, args: ["status", "--porcelain"], context });
  if (status.kind !== "ok") return "git status failed.";
  const merging = await runGit({
    cwd: worktree,
    args: ["rev-parse", "-q", "--verify", "MERGE_HEAD"],
    context,
  });
  if (status.stdout.trim() === "" && merging.kind !== "ok") return undefined;
  const added = await runGit({ cwd: worktree, args: ["add", "--all"], context });
  if (added.kind !== "ok") return "git add failed.";
  const committed = await runGit({
    cwd: worktree,
    args: ["commit", "--no-verify", "--no-gpg-sign", "--quiet", "-m", `Discuss edits: ${title}`],
    env: identityEnv(DEFAULT_MERGE_IDENTITY),
    context,
  });
  return committed.kind === "ok" ? undefined : "git commit failed.";
}

export function createEditLanding(deps: () => EditLandingDeps | undefined): EditLanding {
  const lock = createKeyedLock();

  async function runChecks(
    d: EditLandingDeps,
    threadId: string,
    worktree: string,
  ): Promise<Checked> {
    const commands = await (d.quickChecks ?? readQuickChecks)(worktree);
    const progress = d.progress?.(threadId);
    try {
      for (const argv of commands) {
        progress?.({ state: "queued", since: Date.now() });
        const result = await d.checks.run({
          argv,
          cwd: worktree,
          priority: "gate",
          onStart: () => progress?.({ state: "checking" }),
          context: d.context,
        });
        if (result.outcome !== "pass") return { ok: false, text: checkFailureText(result) };
      }
      return { ok: true, ran: commands.length };
    } finally {
      progress?.(null);
    }
  }

  async function attempt(
    d: EditLandingDeps,
    threadId: string,
    edit: DiscussEditRecord,
    repoPath: string,
    title: string,
  ): Promise<Outcome> {
    const { worktree } = edit;
    const open = await stageResolved({ worktree });
    if (open.kind !== "checked") return { kind: "failed", message: open.message };
    if (open.unresolved.length > 0) {
      return { kind: "stopped", text: conflictText(edit.target, open.unresolved) };
    }
    const uncommitted = await commitEdits(worktree, title, d.context);
    if (uncommitted !== undefined) return { kind: "failed", message: uncommitted };
    // FR-R6: the feature HEAD edits its feature branch itself; the commit is the landing.
    if (edit.branch === edit.target) return { kind: "nothing" };
    const target: LandingTarget = { repoPath, branch: edit.target };
    const tip = await branchTip(target);
    const head = await headSha(worktree, d.context);
    if (tip === undefined || head === undefined) {
      return { kind: "failed", message: `Could not read ${edit.target} or the edit branch.` };
    }
    const landedAlready = await runGit({
      cwd: worktree,
      args: ["merge-base", "--is-ancestor", head, tip],
      context: d.context,
    });
    if (landedAlready.kind === "ok") return { kind: "nothing" };
    const merged = await mergeTip({ worktree, target });
    if (merged.kind === "conflict") {
      return { kind: "stopped", text: conflictText(edit.target, merged.files) };
    }
    if (merged.kind !== "merged") return { kind: "failed", message: merged.message };
    const checked = await runChecks(d, threadId, worktree);
    if (!checked.ok) return { kind: "stopped", text: checked.text };
    const landed = await landNode({
      worktree,
      target,
      mergedTip: merged.tip,
      locks: d.locks,
      inPlace: d.inPlace,
      regate: async () => {
        const rerun = await runChecks(d, threadId, worktree);
        return { ok: rerun.ok, record: rerun };
      },
    });
    switch (landed.kind) {
      case "landed":
        return { kind: "landed", sha: landed.sha, checks: checked.ran };
      case "checked_out":
        return { kind: "waiting", path: landed.path };
      case "conflict":
        return { kind: "stopped", text: conflictText(edit.target, landed.files) };
      case "regate_failed":
        return {
          kind: "stopped",
          text: landed.record.ok ? "The quick checks failed." : landed.record.text,
        };
      default:
        return { kind: "failed", message: landed.message };
    }
  }

  /** Stores the outcome on the node and writes what the user and the node see. */
  async function settle(
    d: EditLandingDeps,
    threadId: string,
    conversationId: ConversationId,
    edit: DiscussEditRecord,
    outcome: Outcome,
    retry: boolean,
  ): Promise<void> {
    const notice = (text: string): CanopyNoticeData => ({ cause: "edit_landing", text });
    let write: CanopyNoticeData | undefined;
    let input: { readonly content: string; readonly requestId: string } | undefined;
    let next: Flags = {};
    switch (outcome.kind) {
      case "nothing":
        next = {};
        break;
      case "landed": {
        const checked =
          outcome.checks === 0
            ? " No quick checks ran: the repository has no typecheck or lint script."
            : "";
        write = notice(
          `Your edits landed on ${edit.target} at ${outcome.sha.slice(0, 7)}.${checked}`,
        );
        next = {};
        break;
      }
      case "waiting":
        if (edit.waiting !== true) {
          write = notice(
            `Your edits wait to land: ${edit.target} is checked out at ${outcome.path} by a ` +
              "node that is running. They land when it stops.",
          );
        }
        next = { retried: edit.retried, blocked: edit.blocked, waiting: true };
        break;
      case "stopped":
        if (retry) {
          input = {
            content:
              `Your edits did not land on ${edit.target}.\n\n${outcome.text}\n\n` +
              "Fix this now. The server tries to land your edits again when this turn ends.",
            requestId: `${EDIT_RETRY_REQUEST_PREFIX}${threadId}:${Date.now()}`,
          };
          next = { retried: true };
        } else {
          write = notice(`Your edits did not land on ${edit.target}.\n\n${outcome.text}`);
          next = { retried: edit.retried, blocked: outcome.text };
        }
        break;
      case "failed":
        write = notice(`Your edits did not land on ${edit.target}: ${outcome.message}`);
        next = { retried: edit.retried, blocked: outcome.message };
        break;
    }
    const conversation =
      write === undefined && input === undefined
        ? undefined
        : await d.harness.conversation(conversationId, d.context);
    await d.harness.commit(async (tx) => {
      const thread = d.projection.thread(threadId);
      if (thread === undefined) return;
      const row = await tx.doc(ThreadDocs, threadId, thread.doc);
      const record = row.discussEdit;
      if (record === undefined) return;
      if (next.retried === true) record.retried = true;
      else delete record.retried;
      if (next.blocked === undefined) delete record.blocked;
      else record.blocked = next.blocked;
      if (next.waiting === true) record.waiting = true;
      else delete record.waiting;
      if (write !== undefined) {
        await conversation?.submit(tx, {
          type: "write",
          entry: { kind: CANOPY_NOTICE_KIND, data: write },
        });
      }
      if (input !== undefined) {
        await conversation?.submit(tx, { type: "input", ...input });
      }
    }, d.context);
  }

  async function land(threadId: string): Promise<void> {
    const d = deps();
    if (d === undefined) return;
    const thread = d.projection.thread(threadId);
    const edit = thread?.doc.discussEdit;
    if (thread === undefined || edit === undefined || thread.doc.deletedAt !== undefined) return;
    const repoPath = d.projection.thread(thread.doc.rootId)?.doc.repo?.path;
    if (repoPath === undefined) return;
    const outcome = await attempt(d, threadId, edit, repoPath, thread.doc.title);
    const retry =
      outcome.kind === "stopped" &&
      edit.retried !== true &&
      budgetPausedOf(d.projection, thread) === undefined;
    await settle(d, threadId, thread.conversationId, edit, outcome, retry);
    if (outcome.kind === "landed") d.afterLanding?.(thread.doc.rootId);
  }

  function guarded(threadId: string): Promise<void> {
    return lock(threadId, () =>
      land(threadId).catch((error: unknown) => {
        deps()?.log.warn({ threadId, err: error }, "discuss edit landing failed");
      }),
    );
  }

  return {
    async runEnded(threadId) {
      await guarded(threadId);
      const d = deps();
      if (d === undefined) return;
      // O2: a run that ended may have freed a branch other nodes' edits wait for.
      const waiting = d.projection
        .threads()
        .filter((each) => each.id !== threadId && each.doc.discussEdit?.waiting === true);
      for (const each of waiting) await guarded(each.id);
    },
  };
}
