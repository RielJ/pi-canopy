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
import { withDigest } from "@/features/journal/digest";
import {
  type ConversationHandle,
  type ConversationId,
  type SubmissionDraft,
  type SubmissionRecord,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable";
import { type ForkGroup, isSettledLifecycle } from "@pi-canopy/shared/threads/fork-group";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { isHeadLed, agentRole, threadRole } from "@pi-canopy/shared/threads/thread-role";
import { applyAgentFor, type DeferredRoleTool } from "@/features/runs/agent-for";
import {
  type PulledSummaryEntryData,
  ROLL_UP_ENTRY_KIND,
  SYNTHESIS_ENTRY_KIND,
  type SynthesisEntryData,
  TREE_DONE_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import { taskFollowsThreadInTx } from "@/features/tasks/task-lifecycle";
import { branchesToCancel, shouldSettle } from "../forks/fork-groups";
import {
  type CompletionFailureDoc,
  Completions,
  ForksDocs,
  SplitJobs,
  ThreadDocs,
} from "../thread-docs";
import { needsParent } from "./roll-up/needs-parent";
import { headWake } from "./roll-up/head-wake";
import {
  type FinishedNode,
  type FinishedTree,
  treeDoneNote,
  treeDoneRequestId,
  treeDoneText,
} from "./tree-done";

/** Request-id prefix of a settled fork group's synthesis input (tree metrics read it). */
export const SYNTHESIS_REQUEST_PREFIX = "synth:";

/** Request-id prefix of a sub-head's roll-up reaching its parent (tree metrics read it). */
export const ROLL_UP_REQUEST_PREFIX = "roll-up:";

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
  /** The `roll_up` tool, offered to a HEAD-led sub-head when its children settle (FR-L2). */
  readonly rollUpTool?: ToolRegistration;
  /** Every thread below root `rootId`, without the root (thread-structure FR-L6). */
  readonly treeOf: (rootId: string) => readonly KnownThread[];
  readonly now: number;
};

export const CANCELLED_DROP_REASON = "Fork cancelled";

export const COMPLETION_PROMPT =
  "[Complete branch] Write this branch's result with write_summary. Call it once, then stop.";

/**
 * F2: a feature driver's completion input. The user confirmed Feature complete, so the summary
 * covers the whole feature rather than one branch.
 */
export const DRIVER_COMPLETION_PROMPT = [
  "[Complete branch] The user confirmed Feature complete. Write the feature's summary with",
  "write_summary in three parts, in order:",
  "1. What shipped: each part of the feature that is done, one line each.",
  "2. Commits per branch: each node's branch name, then its commits (short sha and subject),",
  "   from the node results you received.",
  '3. Open questions: what is unresolved, dropped, or left for later, or "None".',
  "Call write_summary once, then stop.",
].join("\n");

/** The completion input for `row`: a driver (FR-I3) summarises its feature, any other branch itself. */
function completionPrompt(known: Known, row: ThreadDoc): string {
  const role = threadRole(row, (id) => known(id)?.doc);
  return role === "driver" ? DRIVER_COMPLETION_PROMPT : COMPLETION_PROMPT;
}

/**
 * The request id of `groupId`'s synthesis in settle `round`: round 0 is the first settle, round
 * `n > 0` the settle after the n-th Reopen (W10.5). One id per round keeps each settle to one input.
 */
export function synthesisRequestId(groupId: string, round = 0): string {
  return round === 0
    ? `${SYNTHESIS_REQUEST_PREFIX}${groupId}`
    : `${SYNTHESIS_REQUEST_PREFIX}${groupId}:${round}`;
}

/**
 * The synthesis input (W6.4): each branch's result, in group order. After a Reopen (W10.5) only
 * the reopened branches are listed. A branch whose summary the parent already pulled (`pulled`)
 * is listed by title only, since the parent has its summary. `withIds` puts each branch's thread id
 * after its title: a judge in a HEAD-led feature names the branch to `reopen_child` by that id
 * (thread-structure FR-R1), and neither its titles nor its context's short ids resolve.
 */
export function synthesisText(
  group: ForkGroup,
  rowOf: (id: string) => ThreadDoc | undefined,
  pulled: ReadonlySet<string> = new Set(),
  {
    withIds = false,
    only,
  }: {
    readonly withIds?: boolean;
    /** K5: list only these branches; the rest passed and need nothing from the parent. */
    readonly only?: ReadonlySet<string>;
  } = {},
): string {
  const ids = settleIds(group);
  const listed = only === undefined ? ids : ids.filter((id) => only.has(id));
  const skipped = ids.length - listed.length;
  const sections = listed.map((id) => {
    const row = rowOf(id);
    if (row === undefined || row.deletedAt !== undefined) return `### Branch ${id}: deleted`;
    const title = withIds ? `${row.title} (id ${id})` : row.title;
    if (row.lifecycle === "dropped") {
      const reason = row.dropReason === null ? "" : ` (${row.dropReason})`;
      return `### ${title}: dropped${reason}`;
    }
    if (pulled.has(id)) return `### ${title}: done (summary already pulled)`;
    return `### ${title}: done\n\n${row.summary ?? "(no summary)"}`;
  });
  const heading =
    group.reopened === undefined
      ? "[Fork settled] Every branch of this fork has finished. Their results:"
      : "[Fork settled] Reopened branches of this fork have finished again. Their new results:";
  const passedLine =
    skipped === 0
      ? []
      : [
          `${skipped} other ${skipped === 1 ? "branch" : "branches"} passed ${skipped === 1 ? "its" : "their"} code gate and ${skipped === 1 ? "needs" : "need"} nothing from you.`,
        ];
  return [
    heading,
    ...sections,
    ...passedLine,
    "Synthesize these results for the user: what was decided, where branches disagree, " +
      "and what to do next.",
  ].join("\n\n");
}

/** The branches a settle reports: every branch, or after a Reopen only the reopened ones. */
function settleIds(group: ForkGroup): readonly string[] {
  const reopened = group.reopened;
  return reopened === undefined
    ? group.branchIds
    : group.branchIds.filter((id) => reopened.includes(id));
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
    /** Tree workflow C3: the node's journal digest, appended to the prompt. */
    readonly digest?: string;
  },
): Promise<LifecycleOutcome> {
  const row = await readRow(tx, input.deps.known, input.threadId);
  const blocker = completionBlocker(row);
  if (blocker !== null || row === undefined) {
    return { kind: "conflict", message: blocker ?? "No such thread" };
  }
  const completions = await tx.doc(Completions);
  if (completions.active[input.threadId] === input.requestId) return { kind: "unchanged" };
  // A failed turn's own request again is a replay of that request: Retry sends a new one.
  if (completions.failed?.[input.threadId]?.requestId === input.requestId) {
    return { kind: "unchanged" };
  }
  delete completions.failed?.[input.threadId];
  completions.active[input.threadId] = input.requestId;
  await applyAgentFor(tx, input.branch.id, {
    ...agentRole(row, (id) => input.deps.known(id)?.doc),
    offer: ["write_summary"],
  });
  const children = await childStatesLine(tx, input.deps.known, input.branch.id);
  const prompt = completionPrompt(input.deps.known, row);
  await input.branch.submit(tx, {
    type: "input",
    content: withDigest(children === "" ? prompt : `${prompt}\n${children}`, input.digest ?? ""),
    requestId: input.requestId,
  });
  return { kind: "changed" };
}

/**
 * Where each child of the completing node stands at this commit. The node may last have run long
 * before its children finished, and without this its summary reports the state it last saw.
 */
const CHILD_STATE = {
  draft: "not Done",
  active: "not Done",
  completed: "Done",
  dropped: "dropped",
} as const satisfies Record<ThreadDoc["lifecycle"], string>;

async function childStatesLine(tx: Tx, known: Known, conversation: ConversationId) {
  const forks = await tx.doc(ForksDocs, conversation);
  const states: string[] = [];
  for (const group of forks.groups) {
    for (const [id, row] of await readGroupRows(tx, known, group)) {
      if (row.deletedAt !== undefined) continue;
      states.push(`${row.title || id}: ${CHILD_STATE[row.lifecycle]}`);
    }
  }
  return states.length === 0 ? "" : `Your child nodes now: ${states.join("; ")}.`;
}

/** End a completion turn of `thread` in this commit, if one is in progress, and clear a failed one. */
async function endCompletion(tx: Tx, known: Known, thread: KnownThread): Promise<void> {
  const completions = await tx.doc(Completions);
  if (completions.failed !== undefined && thread.id in completions.failed) {
    delete completions.failed[thread.id];
  }
  if (!(thread.id in completions.active)) return;
  delete completions.active[thread.id];
  await retractDeferred(tx, known, thread, ["write_summary"]);
}

/** Tree-roles FR-T4: withdraw deferred tools through `agentFor`, keeping the role's selection. */
async function retractDeferred(
  tx: Tx,
  known: Known,
  thread: KnownThread,
  retract: readonly DeferredRoleTool[] | "all",
): Promise<void> {
  await applyAgentFor(tx, thread.conversationId, {
    ...agentRole(thread.doc, (id) => known(id)?.doc),
    retract,
  });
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
  input: { readonly thread: KnownThread; readonly requestId: string; readonly known: Known },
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
  await retractDeferred(tx, input.known, thread, ["write_summary"]);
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
    readonly rollUpTool?: ToolRegistration;
    /** A paragraph after the synthesis, for the HEAD when its tree finished (FR-L6). */
    readonly note?: string;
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
  const parent = await parentRow(tx, input.known, rows);
  // An Improve root's HEAD gets no synthesis turn: drivers are standalone, and a group left from
  // before that settles silently instead of running a turn over unrelated features.
  if (parent !== undefined && isImproveHead(parent)) {
    delete group.reopened;
    return true;
  }
  const subHead = parent !== undefined && isHeadLedSubHead(parent, input.known);
  const headLed = parent !== undefined && isHeadLed(input.known(parent.rootId)?.doc ?? parent);
  // K5: in a HEAD-led tree the parent hears only about children that need it. With none and no
  // tree-done note, no parent turn runs: a sub-head is rolled up by the server (K6), and the
  // HEAD reads passed nodes in its tree-done summary.
  const only = headLed
    ? new Set(
        settleIds(group).filter((id) => {
          const row = rows.get(id);
          return row !== undefined && needsParent(row);
        }),
      )
    : undefined;
  if (only !== undefined && only.size === 0 && input.note === undefined) {
    delete group.reopened;
    return true;
  }
  if (subHead && input.rollUpTool !== undefined) {
    await applyAgentFor(tx, input.parent.id, {
      ...agentRole(parent, (id) => input.known(id)?.doc),
      offer: ["roll_up"],
    });
  }
  const synthesis = synthesisText(group, rowOf, new Set(parent?.pulledFrom ?? []), {
    withIds: headLed,
    ...(only === undefined ? {} : { only }),
  });
  const barred = subHead && (await readRow(tx, input.known, parent.rootId))?.handoff !== undefined;
  const tail = [subHead ? rollUpHint(barred) : undefined, input.note].filter(
    (part) => part !== undefined,
  );
  await input.parent.submit(tx, {
    type: "input",
    content: [synthesis, ...tail].join("\n\n"),
    requestId: synthesisRequestId(group.id, group.round),
    entry: { kind: SYNTHESIS_ENTRY_KIND, data: { groupId: group.id } satisfies SynthesisEntryData },
  } satisfies SubmissionDraft);
  delete group.reopened;
  return true;
}

/**
 * Thread-structure FR-L2: a Discuss node below a HEAD-led feature root. Its own children's settle
 * offers it `roll_up`, which sends one summary to its parent.
 */
export function isHeadLedSubHead(row: ThreadDoc, known: Known): boolean {
  return threadRole(row, (id) => known(id)?.doc) === "sub_head";
}

/**
 * A sub-head's next step once its children settle. Tree-roles I11: without a handoff doc on the
 * root there is no acceptance bar, so the sub-head checks against its brief.
 */
export function rollUpHint(barred: boolean): string {
  return (
    `You lead this area. If these results meet ${barred ? "your area's acceptance bar" : "your brief"}, ` +
    "call roll_up with one summary for your parent. If they do not, say what is missing."
  );
}

/** The Improve root's HEAD (FR-I1). */
function isImproveHead(row: ThreadDoc): boolean {
  return threadRole(row, () => undefined) === "improve_head";
}

/** The group parent's row, read in the commit; every branch row names the same parent. */
async function parentRow(
  tx: Tx,
  known: Known,
  rows: ReadonlyMap<string, ThreadDoc>,
): Promise<ThreadDoc | undefined> {
  const parentId = [...rows.values()].find((row) => row.parentId !== null)?.parentId ?? null;
  return parentId === null ? undefined : await readRow(tx, known, parentId);
}

/**
 * Why `POST /threads/:id/reopen` cannot reopen `row` now, or null when it can (W10.5). The one rule
 * behind both `reopenInTx` and `ForkBranchView.canReopen`. `otherOpenGroup` is whether the parent
 * has an open group besides `group`: FR-7 allows one, so a settled group cannot reopen then.
 */
export function reopenBlocker(input: {
  readonly row: ThreadDoc | undefined;
  readonly group: ForkGroup | undefined;
  readonly otherOpenGroup: boolean;
}): string | null {
  const { row, group } = input;
  if (row === undefined || row.deletedAt !== undefined || group === undefined) {
    return "No such thread";
  }
  if (row.lifecycle !== "completed") return `A ${row.lifecycle} branch cannot be reopened`;
  if (group.state === "cancelled") return "The fork was cancelled";
  if (group.state === "settled" && input.otherOpenGroup) {
    return "Another fork is open on the parent; finish or cancel it first";
  }
  return null;
}

/**
 * Reopen a Done branch (W10.5, §12): it turns active again, and its group reopens if it had
 * settled, starting the next settle round. The group remembers the branch, so the next synthesis
 * lists only reopened branches. The parent's pull of the branch is cleared, since its summary will
 * change. Replay-safe: the branch keeps the `requestId` of its latest reopen.
 */
export async function reopenInTx(
  tx: Tx,
  input: {
    readonly threadId: string;
    readonly requestId: string;
    readonly parentId: ConversationId;
    readonly parentThreadId: string;
    readonly known: Known;
    /** Thread-structure FR-R3: the branch's Done waiters, from {@link doneWaiters}. */
    readonly waiters?: readonly string[];
  },
): Promise<LifecycleOutcome> {
  const row = await readRow(tx, input.known, input.threadId);
  if (row?.reopenRequestId === input.requestId) return { kind: "unchanged" };
  const forks = await tx.doc(ForksDocs, input.parentId);
  const group = forks.groups.find((candidate) => candidate.id === row?.forkGroupId);
  const otherOpenGroup = forks.groups.some(
    (candidate) => candidate.state === "open" && candidate.id !== group?.id,
  );
  const blocker = reopenBlocker({ row, group, otherOpenGroup });
  if (blocker !== null || row === undefined || group === undefined) {
    return { kind: "conflict", message: blocker ?? "No such thread" };
  }
  row.lifecycle = "active";
  row.reopenRequestId = input.requestId;
  // K4, U4a: the reopened work is gated and lands again; the old results no longer describe it.
  // K6: a reopened
  // sub-head rolls up again.
  delete row.gate;
  delete row.landing;
  delete row.rolledUp;
  // FR-T4: the task this branch took opens again with it.
  await taskFollowsThreadInTx(tx, {
    threadId: input.threadId,
    taskId: row.taskId,
    event: "reopened",
    now: Date.now(),
  });
  if (group.state === "settled") {
    group.state = "open";
    delete group.settledAt;
    group.round = (group.round ?? 0) + 1;
    group.reopened = [input.threadId];
  } else if (group.round !== undefined && group.reopened?.includes(input.threadId) !== true) {
    // Reopened again before the round settled: the next synthesis lists this branch too.
    group.reopened = [...(group.reopened ?? []), input.threadId];
  }
  const parent = await readRow(tx, input.known, input.parentThreadId);
  if (parent?.pulledFrom?.includes(input.threadId) === true) {
    parent.pulledFrom = parent.pulledFrom.filter((id) => id !== input.threadId);
  }
  await markWaitersInTx(tx, input.known, input.threadId, input.waiters ?? []);
  return { kind: "changed" };
}

/**
 * The fields a fresh branch takes from the waiter it replaces (FR-R4, §11 Q3), tree-roles FR-SH2:
 * what a launch stamped, so the fresh branch runs as the waiter did. `settings`
 * carries its build execution. Not `chain`: the chain's shared worktree holds the commits that
 * conflicted, so the fresh branch builds outside it.
 */
const ReplacedFieldsSchema = ThreadDocSchema.pick({
  skills: true,
  extensions: true,
  modelTier: true,
  askUser: true,
  settings: true,
  autoStart: true,
});

/**
 * FR-R4: in one commit, the fresh branch `freshId` replaces the Done waiter `oldId`, whose merge of
 * its blocker's fix would conflict. The old waiter is dropped and links to the fresh branch, which
 * takes its run fields. Threads that depended on the old waiter (`dependents`) depend on the fresh
 * branch instead, and the Done ones among them merge its fix once it is Done. Replay-safe.
 */
export async function replaceInTx(
  tx: Tx,
  input: {
    readonly known: Known;
    readonly oldId: string;
    readonly freshId: string;
    readonly reason: string;
    readonly dependents: readonly string[];
  },
): Promise<LifecycleOutcome> {
  const old = await readRow(tx, input.known, input.oldId);
  const fresh = await readRow(tx, input.known, input.freshId);
  if (old === undefined || fresh === undefined || old.deletedAt !== undefined) {
    return { kind: "conflict", message: "No such thread" };
  }
  if (old.replacedBy === input.freshId) return { kind: "unchanged" };
  if (old.lifecycle !== "completed") {
    return { kind: "conflict", message: "Only a Done waiter is replaced" };
  }
  // A plain copy: `structuredClone` cannot copy the transaction's doc proxies.
  const { skills, extensions, modelTier, askUser, settings, autoStart } = old;
  const copied = ReplacedFieldsSchema.parse(
    JSON.parse(JSON.stringify({ skills, extensions, modelTier, askUser, settings, autoStart })),
  );
  Object.assign(fresh, copied);
  fresh.replaces = input.oldId;
  old.lifecycle = "dropped";
  old.dropReason = input.reason;
  old.replacedBy = input.freshId;
  delete old.rebaseOn;
  delete old.rebaseMessage;
  for (const id of input.dependents) {
    const dependent = await readRow(tx, input.known, id);
    if (dependent === undefined || !dependent.dependsOn.includes(input.oldId)) continue;
    dependent.dependsOn = dependent.dependsOn.map((dep) =>
      dep === input.oldId ? input.freshId : dep,
    );
  }
  await markWaitersInTx(tx, input.known, input.freshId, input.dependents);
  return { kind: "changed" };
}

/** FR-R3: each live Done waiter of the reopened `blockerId` waits for its fix. */
async function markWaitersInTx(
  tx: Tx,
  known: Known,
  blockerId: string,
  waiters: readonly string[],
): Promise<void> {
  for (const id of waiters) {
    const waiter = await readRow(tx, known, id);
    if (waiter?.lifecycle !== "completed" || waiter.deletedAt !== undefined) continue;
    if (waiter.rebaseOn?.includes(blockerId) === true) continue;
    waiter.rebaseOn = [...(waiter.rebaseOn ?? []), blockerId];
  }
}

/**
 * Thread-structure FR-R3: the live Done threads that depend on `blockerId`. Reopening the blocker
 * marks them, so they merge its fix once it is Done again.
 */
export function doneWaiters(
  threads: readonly { readonly id: string; readonly doc: ThreadDoc }[],
  blockerId: string,
): readonly string[] {
  return threads
    .filter(
      ({ doc }) =>
        doc.lifecycle === "completed" &&
        doc.deletedAt === undefined &&
        doc.dependsOn.includes(blockerId),
    )
    .map(({ id }) => id);
}

export type LifecycleOutcome =
  | { readonly kind: "changed" }
  /** Already in the requested state; nothing changed (a retried request). */
  | { readonly kind: "unchanged" }
  | { readonly kind: "conflict"; readonly message: string };

export type BranchWrite = {
  readonly threadId: string;
  /** The parent of the branch's fork group; undefined when the branch has no group. */
  readonly parent: ParentHandle | undefined;
  readonly deps: LifecycleDeps;
};

/**
 * Thread-structure FR-L6: every node below HEAD-led root `rootId`, read in the commit, once all of
 * them have settled. Undefined while one is still open, and outside a HEAD-led feature.
 */
async function finishedTree(
  tx: Tx,
  deps: LifecycleDeps,
  rootId: string,
): Promise<FinishedTree | undefined> {
  const root = await readRow(tx, deps.known, rootId);
  if (root === undefined || root.deletedAt !== undefined || !isHeadLed(root)) return undefined;
  const nodes: FinishedNode[] = [];
  for (const { id } of deps.treeOf(rootId)) {
    const row = await readRow(tx, deps.known, id);
    if (row === undefined || row.deletedAt !== undefined) continue;
    if (!isSettledLifecycle(row.lifecycle)) return undefined;
    nodes.push({ id, row });
  }
  return nodes.length === 0 ? undefined : { nodes, barred: root.handoff !== undefined };
}

/** The HEAD's own fork group settles with `row`: its synthesis carries the tree-done note. */
function settlesIntoRoot(row: ThreadDoc): boolean {
  return row.forkGroupId !== null && row.parentId === row.rootId;
}

/**
 * Settle the branch's group after `row` changed in this commit. When `row` was the last open node
 * of a HEAD-led tree and its group is the HEAD's own, the HEAD's synthesis says so (FR-L6).
 * Otherwise `treeDoneInTx` tells the HEAD in a commit of its own: Durable refuses a second
 * submit after this commit's table writes.
 */
async function settleAfter(tx: Tx, input: BranchWrite, row: ThreadDoc): Promise<boolean> {
  if (row.forkGroupId === null || input.parent === undefined) return false;
  const tree = settlesIntoRoot(row) ? await finishedTree(tx, input.deps, row.rootId) : undefined;
  return settleInTx(tx, {
    parent: input.parent,
    groupId: row.forkGroupId,
    known: input.deps.known,
    now: input.deps.now,
    rollUpTool: input.deps.rollUpTool,
    ...(tree === undefined ? {} : { note: treeDoneNote(tree) }),
  });
}

/**
 * Thread-structure FR-L6: after `threadId` finished in an earlier commit, tell `root` (its HEAD)
 * that every node of the tree is finished, unless `settleAfter` already said so in the HEAD's
 * synthesis. Sends nothing while a node is open. Idempotent per finish (`treeDoneRequestId`).
 */
export async function treeDoneInTx(
  tx: Tx,
  input: { readonly threadId: string; readonly root: ParentHandle; readonly deps: LifecycleDeps },
): Promise<boolean> {
  const row = await readRow(tx, input.deps.known, input.threadId);
  if (row === undefined || settlesIntoRoot(row)) return false;
  const tree = await finishedTree(tx, input.deps, row.rootId);
  const last = tree?.nodes.find(({ id }) => id === input.threadId);
  if (tree === undefined || last === undefined) return false;
  await input.root.submit(tx, {
    type: "input",
    content: treeDoneText(tree, last),
    requestId: treeDoneRequestId(last),
    entry: {
      kind: TREE_DONE_ENTRY_KIND,
      data: {
        fromThreadId: last.id,
        title: last.row.title,
        summary: last.row.summary ?? "",
      } satisfies PulledSummaryEntryData,
    },
  } satisfies SubmissionDraft);
  return true;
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
  // FR-T4: the task this branch took is Done with it. A HEAD-led root's task waits for the
  // feature's merge into base instead (tree-roles FR-TK1).
  if (row.parentId !== null || !isHeadLed(row)) {
    await taskFollowsThreadInTx(tx, {
      threadId: input.threadId,
      taskId: row.taskId,
      event: "completed",
      now: input.deps.now,
    });
  }
  await endCompletion(tx, input.deps.known, thread);
  await settleAfter(tx, input, row);
  return { kind: "changed" };
}

/**
 * `roll_up` (thread-structure FR-L2): a HEAD-led sub-head whose children have settled is Done with
 * `summary`, and the summary reaches its parent. When this settles the parent's group, the
 * synthesis carries it; otherwise one roll-up entry wakes the parent. A rerun with the same
 * summary changes nothing.
 */
export async function rollUpInTx(
  tx: Tx,
  input: BranchWrite & {
    readonly summary: string;
    /** K6: `server` when every child passed and the server wrote the summary. */
    readonly by?: "agent" | "server";
  },
): Promise<LifecycleOutcome> {
  const thread = input.deps.known(input.threadId);
  const row = await readRow(tx, input.deps.known, input.threadId);
  if (thread === undefined || row === undefined || row.deletedAt !== undefined) {
    return { kind: "conflict", message: "No such thread" };
  }
  if (row.lifecycle === "completed" && row.summary === input.summary) return { kind: "unchanged" };
  if (row.lifecycle !== "active") {
    return { kind: "conflict", message: `A ${row.lifecycle} thread cannot roll up` };
  }
  if (!isHeadLedSubHead(row, input.deps.known) || input.parent === undefined) {
    return { kind: "conflict", message: ROLL_UP_NOT_SUB_HEAD };
  }
  const forks = await tx.doc(ForksDocs, thread.conversationId);
  if (forks.groups.some((group) => group.state === "open")) {
    return { kind: "conflict", message: ROLL_UP_OPEN_CHILDREN };
  }
  row.lifecycle = "completed";
  row.summary = input.summary;
  row.rolledUp = input.by ?? "agent";
  await taskFollowsThreadInTx(tx, {
    threadId: input.threadId,
    taskId: row.taskId,
    event: "completed",
    now: input.deps.now,
  });
  await endCompletion(tx, input.deps.known, thread);
  await retractDeferred(tx, input.deps.known, thread, "all");
  if (await settleAfter(tx, input, row)) return { kind: "changed" };
  // K7: a roll-up to the HEAD waits for the tree-done input, which lists it.
  if (row.parentId === row.rootId && headWake("roll_up") === "queue") return { kind: "changed" };
  await input.parent.submit(tx, {
    type: "input",
    content: `[Roll-up] ${row.title} is done. Its summary:\n\n${input.summary}`,
    requestId: `${ROLL_UP_REQUEST_PREFIX}${input.threadId}:${input.deps.now}`,
    entry: {
      kind: ROLL_UP_ENTRY_KIND,
      data: {
        fromThreadId: input.threadId,
        title: row.title,
        summary: input.summary,
      } satisfies PulledSummaryEntryData,
    },
  } satisfies SubmissionDraft);
  return { kind: "changed" };
}

export const ROLL_UP_NOT_SUB_HEAD =
  "roll_up is only for a Discuss node that leads an area of a HEAD-led feature.";
export const ROLL_UP_OPEN_CHILDREN =
  "Your children are still running. Call roll_up after their results come back.";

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
  // FR-T4: the task this branch took is free to take again.
  await taskFollowsThreadInTx(tx, {
    threadId: input.threadId,
    taskId: row.taskId,
    event: "dropped",
    now: input.deps.now,
  });
  await endCompletion(tx, input.deps.known, thread);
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
    await taskFollowsThreadInTx(tx, {
      threadId: id,
      taskId: row.taskId,
      event: "dropped",
      now: Date.now(),
    });
    await endCompletion(tx, input.known, thread);
  }
  group.state = "cancelled";
  const splitWriterId = await stopSplit(tx, { parentThreadId: input.parentThreadId, group });
  return { kind: "changed", dropped, splitWriterId };
}

/**
 * Tree edits' `remove_node`: drop `threadId` and every node below it that has not settled, in one
 * commit. The target keeps `reason`; the nodes below it get `Removed with "<title>": <reason>`.
 * Every removed node's open fork group is cancelled with no synthesis, so no removed node gets a
 * turn; only the target's own group settles, as a drop does. Returns the dropped ids and the
 * stopped splits' writers, whose runs the caller aborts. Done nodes below it stay Done.
 */
export async function removeSubtreeInTx(
  tx: Tx,
  input: BranchWrite & {
    readonly reason: string;
    /** The unsettled nodes below the target, parents first. */
    readonly below: readonly string[];
  },
): Promise<
  | { readonly kind: "changed"; readonly dropped: readonly string[]; readonly writers: string[] }
  | { readonly kind: "conflict"; readonly message: string }
> {
  const known = input.deps.known;
  const target = await readRow(tx, known, input.threadId);
  if (target === undefined || target.deletedAt !== undefined) {
    return { kind: "conflict", message: "No such thread" };
  }
  if (target.lifecycle === "completed") {
    return { kind: "conflict", message: "A completed branch cannot be dropped" };
  }
  const inherited = `Removed with "${target.title}": ${input.reason}`;
  const dropped: string[] = [];
  const writers: string[] = [];
  for (const id of [input.threadId, ...input.below]) {
    const thread = known(id);
    const row = await readRow(tx, known, id);
    if (thread === undefined || row === undefined || row.deletedAt !== undefined) continue;
    const forks = await tx.doc(ForksDocs, thread.conversationId);
    for (const group of forks.groups) {
      if (group.state !== "open") continue;
      group.state = "cancelled";
      const writer = await stopSplit(tx, { parentThreadId: id, group });
      if (writer !== null) writers.push(writer);
    }
    if (isSettledLifecycle(row.lifecycle)) continue;
    row.lifecycle = "dropped";
    row.dropReason = id === input.threadId ? input.reason : inherited;
    await taskFollowsThreadInTx(tx, {
      threadId: id,
      taskId: row.taskId,
      event: "dropped",
      now: input.deps.now,
    });
    await endCompletion(tx, input.deps.known, thread);
    dropped.push(id);
  }
  await settleAfter(tx, input, target);
  return { kind: "changed", dropped, writers };
}
