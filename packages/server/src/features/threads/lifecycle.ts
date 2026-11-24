/**
 * Branch lifecycle writes inside one commit (spec W6, FR-5, FR-9, FR-16): start a completion
 * turn, complete, drop, cancel a fork group, and settle. Each function takes the caller's `Tx`, so
 * the lifecycle change, the group settling, and the synthesis submission are one atomic commit: a
 * crash leaves all of them or none.
 *
 * - Completion (W6.1, §12.3): the turn is one input to the branch plus a `canopy.completions` entry,
 *   and `write_summary` (deferred, so normally not offered) added to the branch's `modelTools`.
 *   Completing or dropping the branch removes both. When the turn's input settles while the entry
 *   is still there, the turn ended without `write_summary`: `failCompletionInTx` moves the entry to
 *   `failed` and removes the tool. The next completion turn (Retry) clears it.
 * - Settle (FR-9): an open group with at least one branch, every branch settled, becomes `settled`
 *   and the parent gets one synthesis input with `requestId = synth:<groupId>`. Durable keeps a
 *   submission's request id for good (README "After a restart: the same request ID finds the same
 *   submission"), so settling again, by a retry or after a restart, submits nothing new. Durable
 *   does not put the request id on the entry, so the input is placed as a `canopy.synthesis` entry
 *   with `{ groupId }` (README "Input entries"); the model still sees its text as a user message.
 * - Cancel (W6.3): drops only the branches that have not settled; the group becomes `cancelled` and
 *   no synthesis is sent (the user abandoned the fork).
 *
 * Reads inside a commit go through `tx` only (`Session.commit`, `dist/types.d.ts:1098`). `tx.doc`
 * on a family member creates it from the seed when absent, so a row is read only when the
 * projection knows it; an unknown row counts as settled (`isSettledBranch`).
 */
import {
  type ConversationHandle,
  type ConversationId,
  configure,
  type SubmissionDraft,
  type SubmissionRecord,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable";
import {
  type ForkGroup,
  SYNTHESIS_ENTRY_KIND,
  type SynthesisEntryData,
  type ThreadDoc,
} from "@pi-canopy/shared";
import { branchesToCancel, shouldSettle } from "./fork-groups";
import {
  type CompletionFailureDoc,
  Completions,
  ForksDocs,
  SplitJobs,
  ThreadDocs,
} from "./thread-docs";

/** A thread as the projection knows it: the id, its conversation, and the row as a seed. */
export type KnownThread = {
  readonly id: string;
  readonly conversationId: ConversationId;
  readonly doc: ThreadDoc;
};

/** The projection's current view of a thread. */
export type Known = (id: string) => KnownThread | undefined;

/** What every lifecycle write needs besides the transaction. */
export type LifecycleDeps = {
  readonly known: Known;
  /** The `write_summary` tool, enabled on a branch for its completion turn. */
  readonly writeSummaryTool: ToolRegistration;
  readonly now: number;
};

export const CANCELLED_DROP_REASON = "Fork cancelled";

export const COMPLETION_PROMPT =
  "[Complete branch] Write this branch's result with the write_summary tool: the decisions, the " +
  "open questions, and for build threads the branch name, commits, and changed files. Call " +
  "write_summary once, then stop.";

export function synthesisRequestId(groupId: string): string {
  return `synth:${groupId}`;
}

/** The synthesis input (W6.4): every branch's result, in group order. */
export function synthesisText(
  group: ForkGroup,
  rowOf: (id: string) => ThreadDoc | undefined,
): string {
  const sections = group.branchIds.map((id) => {
    const row = rowOf(id);
    if (row === undefined || row.deletedAt !== undefined) return `### Branch ${id}: deleted`;
    if (row.lifecycle === "dropped") {
      const reason = row.dropReason === null ? "" : ` (${row.dropReason})`;
      return `### ${row.title}: dropped${reason}`;
    }
    return `### ${row.title}: done\n\n${row.summary ?? "(no summary)"}`;
  });
  return [
    "[Fork settled] Every branch of this fork has finished. Their results:",
    ...sections,
    "Synthesize these results for the user: what was decided, where branches disagree, " +
      "and what to do next.",
  ].join("\n\n");
}

async function readRow(tx: Tx, known: Known, id: string) {
  const thread = known(id);
  return thread === undefined ? undefined : tx.doc(ThreadDocs, id, thread.doc);
}

/** The request id of `threadId`'s completion turn in progress, read in this commit. */
export async function completionRequestInTx(tx: Tx, threadId: string): Promise<string | undefined> {
  const completions = await tx.doc(Completions);
  return completions.active[threadId];
}

/**
 * Why `POST /threads/:id/complete` cannot start a completion turn for `row` now, or null when it
 * can. The one rule behind both `startCompletionInTx` and `ForkBranchView.canComplete`.
 */
export function completionBlocker(row: ThreadDoc | undefined): string | null {
  if (row === undefined || row.deletedAt !== undefined) return "No such thread";
  if (row.lifecycle !== "active") return `A ${row.lifecycle} branch cannot be completed`;
  return null;
}

/**
 * Start (or restart, after a failed summary) the completion turn of an active branch. Returns
 * `unchanged` when a turn with this `requestId` is already in progress (a retried request).
 */
export async function startCompletionInTx(
  tx: Tx,
  input: {
    readonly branch: ConversationHandle;
    readonly threadId: string;
    readonly requestId: string;
    readonly deps: LifecycleDeps;
  },
): Promise<LifecycleOutcome> {
  const blocker = completionBlocker(await readRow(tx, input.deps.known, input.threadId));
  if (blocker !== null) return { kind: "conflict", message: blocker };
  const completions = await tx.doc(Completions);
  if (completions.active[input.threadId] === input.requestId) return { kind: "unchanged" };
  // A failed turn's own request again is a replay of that request: Retry sends a new one.
  if (completions.failed?.[input.threadId]?.requestId === input.requestId) {
    return { kind: "unchanged" };
  }
  delete completions.failed?.[input.threadId];
  completions.active[input.threadId] = input.requestId;
  await configure(tx, input.branch.id, { modelTools: { add: [input.deps.writeSummaryTool] } });
  await input.branch.submit(tx, {
    type: "input",
    content: COMPLETION_PROMPT,
    requestId: input.requestId,
  });
  return { kind: "changed" };
}

/** End a completion turn of `thread` in this commit, if one is in progress, and clear a failed one. */
async function endCompletion(tx: Tx, thread: KnownThread): Promise<void> {
  const completions = await tx.doc(Completions);
  if (completions.failed !== undefined && thread.id in completions.failed) {
    delete completions.failed[thread.id];
  }
  if (!(thread.id in completions.active)) return;
  delete completions.active[thread.id];
  await configure(tx, thread.conversationId, { modelTools: null });
}

export const NO_SUMMARY_ERROR = "The completion turn ended without calling write_summary.";

/**
 * Why a settled completion input failed, or null while it has not settled. `done` means the turn
 * answered; had it called `write_summary`, the entry would be gone already.
 */
export function completionFailure(submission: SubmissionRecord | undefined): string | null {
  if (submission === undefined) return null;
  switch (submission.status) {
    case "queued":
    case "placed":
      return null;
    case "done":
      return NO_SUMMARY_ERROR;
    case "unanswered": {
      const detail = typeof submission.detail === "string" ? `: ${submission.detail}` : "";
      return `The completion turn ended: ${submission.reason}${detail}`;
    }
    default: {
      const exhaustive: never = submission;
      return exhaustive;
    }
  }
}

/**
 * Fail `threadId`'s completion turn `requestId` (§12.3) when its input has settled and the turn is
 * still active, i.e. it ended without `write_summary`. Idempotent and safe to call for any request:
 * a turn that completed, moved on, or is still running is left alone.
 */
export async function failCompletionInTx(
  tx: Tx,
  input: { readonly thread: KnownThread; readonly requestId: string },
): Promise<LifecycleOutcome> {
  const { thread, requestId } = input;
  const completions = await tx.doc(Completions);
  if (completions.active[thread.id] !== requestId) return { kind: "unchanged" };
  const error = completionFailure(await tx.submissionByRequest(thread.conversationId, requestId));
  if (error === null) return { kind: "unchanged" };
  delete completions.active[thread.id];
  const failure: CompletionFailureDoc = { requestId, error };
  if (completions.failed === undefined) completions.failed = { [thread.id]: failure };
  else completions.failed[thread.id] = failure;
  await configure(tx, thread.conversationId, { modelTools: null });
  return { kind: "changed" };
}

/** Submits a draft to the group's parent conversation in the caller's commit. */
export type ParentHandle = Pick<ConversationHandle, "id" | "submit">;

/**
 * Every branch row of `group`, read in the commit. A transaction returns one draft per document,
 * so a row changed earlier in the same commit reads its new value.
 */
async function readGroupRows(tx: Tx, known: Known, group: ForkGroup) {
  const rows = new Map<string, ThreadDoc>();
  for (const id of group.branchIds) {
    const row = await readRow(tx, known, id);
    if (row !== undefined) rows.set(id, row);
  }
  return rows;
}

/**
 * Settle `groupId` when FR-9 holds and submit the synthesis to the parent. Returns true when the
 * group settled in this commit. Idempotent: a group that is no longer open is left alone.
 */
export async function settleInTx(
  tx: Tx,
  input: {
    readonly parent: ParentHandle;
    readonly groupId: string;
    readonly known: Known;
    readonly now: number;
  },
): Promise<boolean> {
  const forks = await tx.doc(ForksDocs, input.parent.id);
  const group = forks.groups.find((candidate) => candidate.id === input.groupId);
  if (group === undefined || group.state !== "open") return false;
  const rows = await readGroupRows(tx, input.known, group);
  const rowOf = (id: string) => rows.get(id);
  if (!shouldSettle(group, rowOf)) return false;
  group.state = "settled";
  group.settledAt = input.now;
  await input.parent.submit(tx, {
    type: "input",
    content: synthesisText(group, rowOf),
    requestId: synthesisRequestId(group.id),
    entry: { kind: SYNTHESIS_ENTRY_KIND, data: { groupId: group.id } satisfies SynthesisEntryData },
  } satisfies SubmissionDraft);
  return true;
}

export type LifecycleOutcome =
  | { readonly kind: "changed" }
  /** Already in the requested state; nothing changed (a retried request). */
  | { readonly kind: "unchanged" }
  | { readonly kind: "conflict"; readonly message: string };

type BranchWrite = {
  readonly threadId: string;
  /** The parent of the branch's fork group; undefined when the branch has no group. */
  readonly parent: ParentHandle | undefined;
  readonly deps: LifecycleDeps;
};

/** Settle the branch's group after `row` changed in this commit. */
async function settleAfter(tx: Tx, input: BranchWrite, row: ThreadDoc): Promise<void> {
  if (row.forkGroupId === null || input.parent === undefined) return;
  await settleInTx(tx, {
    parent: input.parent,
    groupId: row.forkGroupId,
    known: input.deps.known,
    now: input.deps.now,
  });
}

/**
 * Complete an active branch with `summary` (FR-16), or replace the summary of a completed one
 * (§12.3: it stays editable after Done). Settles the group when this was its last open branch.
 * `requireCompletion` (the `write_summary` tool) refuses unless a completion turn is in progress.
 */
export async function completeInTx(
  tx: Tx,
  input: BranchWrite & { readonly summary: string; readonly requireCompletion: boolean },
): Promise<LifecycleOutcome> {
  const thread = input.deps.known(input.threadId);
  const row = await readRow(tx, input.deps.known, input.threadId);
  if (thread === undefined || row === undefined || row.deletedAt !== undefined) {
    return { kind: "conflict", message: "No such thread" };
  }
  if (row.lifecycle === "completed") {
    if (row.summary === input.summary) return { kind: "unchanged" };
    if (input.requireCompletion) {
      return { kind: "conflict", message: "The branch is already Done" };
    }
    row.summary = input.summary;
    return { kind: "changed" };
  }
  if (row.lifecycle !== "active") {
    return { kind: "conflict", message: `A ${row.lifecycle} branch cannot be completed` };
  }
  if (input.requireCompletion && (await completionRequestInTx(tx, input.threadId)) === undefined) {
    return { kind: "conflict", message: "write_summary works only in the completion turn" };
  }
  row.lifecycle = "completed";
  row.summary = input.summary;
  await endCompletion(tx, thread);
  await settleAfter(tx, input, row);
  return { kind: "changed" };
}

/** Drop a draft or active branch (W6.2) and settle its group when this was its last open branch. */
export async function dropInTx(
  tx: Tx,
  input: BranchWrite & { readonly reason: string | null },
): Promise<LifecycleOutcome> {
  const thread = input.deps.known(input.threadId);
  const row = await readRow(tx, input.deps.known, input.threadId);
  if (thread === undefined || row === undefined || row.deletedAt !== undefined) {
    return { kind: "conflict", message: "No such thread" };
  }
  if (row.lifecycle === "dropped") return { kind: "unchanged" };
  if (row.lifecycle === "completed") {
    return { kind: "conflict", message: "A completed branch cannot be dropped" };
  }
  row.lifecycle = "dropped";
  row.dropReason = input.reason;
  await endCompletion(tx, thread);
  await settleAfter(tx, input, row);
  return { kind: "changed" };
}

/**
 * W10.4: cancelling a group stops its split. The job turns `cancelled`, so the splitter's
 * `split_threads` refuses, `BranchService.addBranch` creates none of its drafts, and its settling
 * records no failure; the group's `split` is cleared, so the card shows no Splitting and no error.
 * Returns the writer to abort, if the split was running.
 */
async function stopSplit(
  tx: Tx,
  input: { readonly parentThreadId: string; readonly group: ForkGroup },
): Promise<string | null> {
  const split = input.group.split;
  delete input.group.split;
  if (split?.state !== "running") return null;
  // The job was written with `split`; the seed only covers a missing one.
  const job = await tx.doc(SplitJobs, split.requestId, {
    parentId: input.parentThreadId,
    groupId: input.group.id,
    anchorEntryId: input.group.anchorEntryId,
    hint: null,
    execution: null,
    mode: null,
    writerId: null,
    state: "cancelled",
    proposed: false,
  });
  if (job.state === "running") job.state = "cancelled";
  return job.writerId;
}

/**
 * Cancel fork (W6.3): drop every branch of the open group that has not settled and mark the group
 * `cancelled`. Returns the dropped branch ids, so the caller can abort their runs. A running split
 * on the group stops (W10.4): its `split` is cleared, so the splitter creates no more drafts.
 */
export async function cancelGroupInTx(
  tx: Tx,
  input: {
    readonly parentId: ConversationId;
    readonly parentThreadId: string;
    readonly groupId: string;
    readonly known: Known;
  },
): Promise<
  | {
      readonly kind: "changed";
      readonly dropped: readonly string[];
      /** The stopped split's writer, whose run the caller aborts; null when none was running. */
      readonly splitWriterId: string | null;
    }
  | { readonly kind: "unchanged" }
  | { readonly kind: "conflict"; readonly message: string }
> {
  const forks = await tx.doc(ForksDocs, input.parentId);
  const group = forks.groups.find((candidate) => candidate.id === input.groupId);
  if (group === undefined) return { kind: "conflict", message: "No such fork group" };
  if (group.state === "cancelled") return { kind: "unchanged" };
  if (group.state === "settled") {
    return { kind: "conflict", message: "The fork group has already settled" };
  }
  const rows = await readGroupRows(tx, input.known, group);
  const dropped = branchesToCancel(group, (id) => rows.get(id));
  for (const id of dropped) {
    const thread = input.known(id);
    const row = await readRow(tx, input.known, id);
    if (thread === undefined || row === undefined) continue;
    row.lifecycle = "dropped";
    row.dropReason = CANCELLED_DROP_REASON;
    await endCompletion(tx, thread);
  }
  group.state = "cancelled";
  const splitWriterId = await stopSplit(tx, { parentThreadId: input.parentThreadId, group });
  return { kind: "changed", dropped, splitWriterId };
}
