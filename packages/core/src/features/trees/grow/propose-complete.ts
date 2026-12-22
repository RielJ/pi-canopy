/**
 * `propose_complete`: a driver says its feature is finished. The summary waits on the driver as the
 * Feature complete card until the user confirms it, a newer proposal replaces it, or new work
 * reaches the driver after it was done (`children/reactivate.ts`).
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { CompleteRequest } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import { conflict, notFound } from "../cards/answer-card";
import { END_YOUR_TURN } from "../cards/ask-user";
import type { CompleteNode } from "../finish/complete-node";
import type { ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolText } from "../tools/define-tool";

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
  records: Pick<ThreadRecords, "updateThread">;
}): NodeTool {
  return defineNodeTool({
    name: "propose_complete",
    description:
      "Tell the user the feature is complete. They see your summary and confirm it, which ends " +
      "your work. Call it again to replace the summary.",
    args: ProposeCompleteArgsSchema,
    execute({ summary }, { threadId }) {
      records.updateThread({ id: threadId, patch: { pendingCompletion: summary } });
      return toolText(`The user is asked to confirm. ${END_YOUR_TURN}`);
    },
  });
}

export type ConfirmFeatureComplete = (
  threadId: ThreadId,
  requestId: CompleteRequest["requestId"],
) => Promise<void>;

/** The user confirms the card: the driver is done, with its summary. A repeat changes nothing. */
export function createConfirmFeatureComplete({
  records,
  completeNode,
}: {
  records: Pick<ThreadRecords, "getThread">;
  completeNode: CompleteNode;
}): ConfirmFeatureComplete {
  return async (threadId, requestId) => {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    if (thread.lifecycle === "completed") return;
    if (thread.pendingCompletion === null) {
      throw conflict("This node has not proposed that its feature is complete.");
    }
    await completeNode(threadId, { requestId, summary: thread.pendingCompletion });
  };
}
