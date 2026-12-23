/**
 * `propose_complete`: a head says that all sessions it started are finished (GR-4). The summary
 * waits on the head as a card until the user confirms it, which closes the head's tree as done, or
 * a newer proposal replaces it. A head that starts more sessions takes it back.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { CompleteRequest } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import { conflict, notFound } from "../cards/answer-card";
import { END_YOUR_TURN } from "../cards/ask-user";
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
  records: Pick<ThreadRecords, "listTrees" | "updateThread">;
}): NodeTool {
  return defineNodeTool({
    name: "propose_complete",
    description:
      "Tell the user that every session you started is finished and nothing is left to do. They " +
      "see your summary and confirm it, which closes this session. Call it again to replace the " +
      "summary.",
    args: ProposeCompleteArgsSchema,
    execute({ summary }, { threadId }) {
      if (records.listTrees({ driverId: threadId }).length === 0) {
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

/** The user confirms the card: the head's tree is closed as done. */
export function createConfirmFeatureComplete({
  records,
  close,
}: {
  records: Pick<ThreadRecords, "getThread" | "updateThread">;
  close: Pick<TreeClose, "close">;
}): ConfirmFeatureComplete {
  return async (threadId, requestId) => {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    if (thread.pendingCompletion === null) {
      throw conflict("This session has not proposed that everything is finished.");
    }
    const result = await close.close({ threadId, requestId, outcome: "done" });
    if (result.kind === "not_found") throw notFound(result.message);
    if (result.kind !== "closed") throw conflict(result.message);
    records.updateThread({ id: threadId, patch: { pendingCompletion: null } });
  };
}
