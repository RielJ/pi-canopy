/**
 * `finish({ summary, contracts, decisions, gaps, verify })` (tree workflow K1a): a Build node ends
 * its work with its structured note. The server fills in the files changed since the build started
 * (committed, uncommitted and untracked) and those outside the node's plan `owns`, then stores the
 * note in one commit: as a journal `note` entry and as the thread's summary, which handoffs and
 * roll-ups already read. It does not set Done; the completion turn still does (K1b changes that).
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
import type { Context } from "@earendil-works/chord/context";
import { defineTool, type DocumentReader, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  FINISH_TOOL_NAME,
  FinishArgsSchema,
  type FinishResult,
  noteFrom,
  noteSummaryText,
} from "@pi-canopy/shared/journal/finish";
import { type PlanBranch, PlanSchema } from "@pi-canopy/shared/threads/plan";
import { reopenCount, type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { z } from "zod";
import type { CheckQueue } from "@/features/checks/check-queue";
import { gateFailureText, gateRecord, runGate } from "@/features/checks/gate";
import type { GateProgressTracker } from "@/features/checks/gate-progress";
import { PlanDocs } from "@/features/plans/plan-docs";
import { git } from "@/features/threads/repo";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { appendJournalEntry } from "./journal-store";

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

/** The plan branch that created `threadId`; undefined for a hand-made thread. */
async function planBranchOf(
  read: DocumentReader,
  input: { readonly threadId: string; readonly thread: ThreadDoc },
  context: Context,
): Promise<PlanBranch | undefined> {
  if (input.thread.planId === undefined) return undefined;
  const stored = await read.snapshot(PlanDocs, input.thread.planId, context);
  const plan = PlanSchema.safeParse(stored?.plan);
  if (!plan.success || plan.data.state !== "launched") return undefined;
  const { threadIds } = plan.data.launched;
  return plan.data.branches.find((branch) => threadIds[branch.key] === input.threadId);
}

export type FinishToolOptions = {
  readonly git?: GitRun;
  /** The check queue the gate runs `accept` through (K4). Without it, no gate runs. */
  readonly checks?: Pick<CheckQueue, "run">;
  readonly gateProgress?: Pick<GateProgressTracker, "reporter">;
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
      const note = noteFrom({ args: args.data, filesChanged, owns: branch?.owns });
      const reopens = reopenCount(thread.verdicts);
      const gate =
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
              requestId: build.requestId ?? build.startSha,
              prior: thread.gate,
              reopens,
              filesOutsideOwns: note.filesOutsideOwns,
              manual: branch.acceptManual?.length ?? 0,
              at: now(),
            });
      if (gate !== undefined && gate.result !== "pass" && !gate.toParent) {
        await api.commit(async (tx) => {
          const row = await tx.doc(ThreadDocs, threadId, thread);
          if (row.lifecycle === "active") row.gate = gate;
        }, context);
        return { ...failed(gateFailureText(gate, reopens)), details: { gate } };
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
          if (gate !== undefined) row.gate = gate;
        }
        return entry.type === "note" ? entry.note : note;
      }, context);
      const outside =
        stored.filesOutsideOwns.length === 0
          ? ""
          : ` These changed files are outside the paths you own: ${stored.filesOutsideOwns.join(", ")}.`;
      const gateText =
        gate === undefined
          ? ""
          : gate.result === "pass"
            ? " The gate passed."
            : `\n${gateFailureText(gate, reopens)}`;
      return {
        output: [
          {
            type: "text",
            text:
              `Note stored with ${stored.filesChanged.length} changed files.` +
              (leftovers.kind === "committed" ? " Your uncommitted changes were committed." : "") +
              outside +
              gateText,
          },
        ],
        details: { note: stored, ...(gate === undefined ? {} : { gate }) } satisfies FinishResult,
      };
    },
  });
}
