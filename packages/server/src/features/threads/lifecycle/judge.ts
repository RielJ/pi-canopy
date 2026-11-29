/**
 * The Discuss judge's reopen with feedback (thread-structure FR-R1, FR-R2, FR-R5).
 *
 * - The nearest Discuss ancestor of a Done Build node (a sub-head or the HEAD) judges it. A failed
 *   judgment calls `reopen_child` with a failure tag and feedback; it is recorded as a verdict on
 *   the node's `ThreadDoc`.
 * - While reopens remain, the node reopens in the same commit (`reopenInTx`). The feedback reaches
 *   the node as its next build message through the auto-start watcher
 *   (`deliverReopenFeedback`), because a Build message goes through the build queue, which the
 *   runs feature owns.
 * - The third failed judgment, or a second verdict with a tag already used, does not reopen. The
 *   node stays Done but shows Needs you (`deriveStatus`), and a notice on the node lists every
 *   verdict. Your own Reopen clears the verdicts.
 *
 * Replay-safe: the verdict keeps the call's request id, and the reopen uses it too.
 */
import type { Context } from "@earendil-works/chord/context";
import type { SubmissionDraft, ToolExecutionApi } from "@earendil-works/pi-durable";
import {
  reopenStop,
  type ReopenStop,
  type Verdict,
  type VerdictTag,
} from "@pi-canopy/shared/threads/thread-doc";
import { isHeadLed, leadsTree, threadRole } from "@pi-canopy/shared/threads/thread-role";
import {
  CANOPY_NOTICE_KIND,
  type CanopyNoticeData,
} from "@pi-canopy/shared/threads/transcript-entries";
import { ThreadDocs } from "../thread-docs";
import { descendantsOf, resolveRef } from "../tree-edit/tree-scope";
import type { ProjectedThread, ThreadProjection } from "../views/projection";
import { doneWaiters, reopenInTx } from "./lifecycle";

/** Request-id prefix of a failed verdict; its reopen feedback reuses the id (tree metrics read it). */
export const VERDICT_REQUEST_PREFIX = "verdict:";

type ToolApi = Pick<ToolExecutionApi, "commit" | "conversation">;

export type ReopenChildResult =
  | { readonly ok: true; readonly stopped: ReopenStop | null; readonly title: string }
  | { readonly ok: false; readonly message: string };

export type ReopenChildHandler = (input: {
  readonly threadId: string;
  readonly childId: string;
  readonly tag: VerdictTag;
  readonly feedback: string;
  readonly callId: string;
  readonly api: ToolApi;
}) => Promise<ReopenChildResult>;

type Projection = Pick<ThreadProjection, "thread" | "threads" | "forkGroup">;

function live(thread: ProjectedThread | undefined): ProjectedThread | undefined {
  return thread === undefined || thread.doc.deletedAt !== undefined ? undefined : thread;
}

/** FR-R5: the node's nearest ancestor that is a HEAD or a Discuss node; Build parents are skipped. */
export function nearestJudge(
  node: ProjectedThread,
  thread: (id: string) => ProjectedThread | undefined,
): ProjectedThread | undefined {
  const lookup = (id: string) => thread(id)?.doc;
  // Tree-roles FR-RL1: only the HEAD and sub-heads judge. A Build node under a helper is judged by
  // the lead above that helper.
  let at = node.doc.parentId === null ? undefined : thread(node.doc.parentId);
  while (at !== undefined && at.doc.kind !== "head" && !leadsTree(threadRole(at.doc, lookup))) {
    at = at.doc.parentId === null ? undefined : thread(at.doc.parentId);
  }
  return at;
}

/** Why `judge` cannot judge `node`, or null when it can. */
function judgeRefusal(
  projection: Projection,
  judge: ProjectedThread,
  node: ProjectedThread,
): string | null {
  const root = projection.thread(node.doc.rootId);
  if (root === undefined || !isHeadLed(root.doc)) {
    return "Only nodes of a HEAD-led feature are judged with reopen_child.";
  }
  if (node.doc.kind === "head" || node.doc.mode !== "build") {
    return `"${node.doc.title}" is not a Build node; only Build nodes are judged.`;
  }
  if (nearestJudge(node, projection.thread)?.id !== judge.id) {
    return `You do not judge "${node.doc.title}": the nearest HEAD or sub-head above it does.`;
  }
  return null;
}

function stopNotice(stop: ReopenStop, verdicts: readonly Verdict[]): CanopyNoticeData {
  const text =
    stop === "looping"
      ? "Looping: the parent judged the same failure twice. You decide what happens next."
      : `The parent judged it failed ${verdicts.length} times. You decide what happens next.`;
  return {
    cause: "reopen_stopped",
    text,
    verdicts: verdicts.map(({ tag, feedback }) => ({ tag, feedback })),
  };
}

export function createJudge({
  projection,
  context,
  now = Date.now,
}: {
  projection: Projection;
  context: Context;
  now?: () => number;
}): ReopenChildHandler {
  return async ({ threadId, childId, tag, feedback, callId, api }) => {
    const judge = live(projection.thread(threadId));
    if (judge === undefined) return { ok: false, message: "No such thread" };
    // The roster names nodes as `thread:<id>`; accept that and unique id prefixes, as tree edits do.
    const found = resolveRef(descendantsOf(projection, judge.id), childId);
    if (!found.ok) return found;
    const node = found.value;
    const refusal = judgeRefusal(projection, judge, node);
    if (refusal !== null) return { ok: false, message: refusal };
    const located =
      node.doc.forkGroupId === null ? undefined : projection.forkGroup(node.doc.forkGroupId);
    const groupParent =
      located === undefined ? undefined : live(projection.thread(located.parentId));
    if (groupParent === undefined) return { ok: false, message: "No such thread" };
    const conversation = await api.conversation(node.conversationId, context);
    if (conversation === undefined) return { ok: false, message: "No such thread" };
    const requestId = `${VERDICT_REQUEST_PREFIX}${node.id}:${callId}`;
    const known = (id: string) => projection.thread(id);

    return api.commit(async (tx): Promise<ReopenChildResult> => {
      const row = await tx.doc(ThreadDocs, node.id, node.doc);
      const title = row.title;
      if (row.verdicts?.some((verdict) => verdict.requestId === requestId) === true) {
        return { ok: true, stopped: reopenStop(row.verdicts), title };
      }
      if (row.lifecycle !== "completed") {
        return { ok: false, message: `"${title}" is not Done; judge it once it is.` };
      }
      const verdicts = [...(row.verdicts ?? []), { tag, feedback, at: now(), requestId }];
      const stop = reopenStop(verdicts);
      if (stop === null) {
        const reopened = await reopenInTx(tx, {
          threadId: node.id,
          requestId,
          parentId: groupParent.conversationId,
          parentThreadId: groupParent.id,
          known,
          waiters: doneWaiters(projection.threads(), node.id),
        });
        if (reopened.kind === "conflict") return { ok: false, message: reopened.message };
      } else {
        await conversation.submit(tx, {
          type: "write",
          entry: { kind: CANOPY_NOTICE_KIND, data: stopNotice(stop, verdicts) },
        } satisfies SubmissionDraft);
      }
      row.verdicts = verdicts;
      return { ok: true, stopped: stop, title };
    }, context);
  };
}
