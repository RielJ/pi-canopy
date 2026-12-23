/**
 * `propose_complete`: a head says that all sessions it started are finished, or a driver that its
 * feature is (GR-4). Confirming closes the head's tree as done. The summary waits on the node as the
 * Feature complete card until the user confirms it, a newer proposal replaces it, or new work
 * reaches the driver after it was done (`children/reactivate.ts`). A head that starts more sessions
 * takes it back.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { CompleteRequest } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import { conflict, notFound } from "../cards/answer-card";
import { END_YOUR_TURN } from "../cards/ask-user";
import type { CompleteNode } from "../finish/complete-node";
import type { TreeClose } from "../close/tree-close";
import type { ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";

const ProposeCompleteArgsSchema = z.strictObject({
  summary: z
    .string()
    .trim()
    .min(1)
    .describe("Markdown for the user: what shipped, in which trees, and the questions left open."),
});

export function createProposeCompleteTool({
  records,
}: {
  records: Pick<ThreadRecords, "getThread" | "listTrees" | "updateThread">;
}): NodeTool {
  return defineNodeTool({
    name: "propose_complete",
    description:
      "Tell the user that every session you started is finished and nothing is left to do. They " +
      "see your summary and confirm it, which closes this session. Call it again to replace the " +
      "summary.",
    args: ProposeCompleteArgsSchema,
    execute({ summary }, { threadId }) {
      const isHead = records.getThread(threadId)?.parentId === null;
      if (isHead && records.listTrees({ driverId: threadId }).length === 0) {
        return toolError(
          "You started no other sessions. Just tell the user what you did: they close this one.",
        );
      }
      records.updateThread({ id: threadId, patch: { pendingCompletion: summary } });
      return toolText(`The user is asked to confirm. ${END_YOUR_TURN}`);
    },
  });
}

export type ConfirmFeatureComplete = (
  threadId: ThreadId,
  requestId: CompleteRequest["requestId"],
) => Promise<void>;

/**
 * The user confirms the card: the driver is done, with its summary, or the head's tree is closed.
 * A repeat changes nothing.
 */
export function createConfirmFeatureComplete({
  records,
  completeNode,
  close,
}: {
  records: Pick<ThreadRecords, "getThread" | "getTree" | "updateThread">;
  completeNode: CompleteNode;
  close: Pick<TreeClose, "close">;
}): ConfirmFeatureComplete {
  return async (threadId, requestId) => {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    if (thread.lifecycle === "completed") return;
    if (thread.pendingCompletion === null) {
      throw conflict("This node has not proposed that its feature is complete.");
    }
    if (thread.parentId !== null) {
      await completeNode(threadId, { requestId, summary: thread.pendingCompletion });
      return;
    }
    const result = await close.close({ threadId, requestId, outcome: "done" });
    if (result.kind === "not_found") throw notFound(result.message);
    if (result.kind !== "closed") throw conflict(result.message);
    records.updateThread({ id: threadId, patch: { pendingCompletion: null } });
  };
}
