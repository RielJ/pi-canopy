/**
 * `propose_complete`: a head says that all sessions it started are finished (GR-4). The summary
 * waits on the head as a card until the user confirms it, which closes the head's tree as done, or
 * dismisses it, or a newer proposal replaces it. A head that starts more sessions takes it back.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { CompleteRequest } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import { conflict, notFound } from "../cards/answer-card";
import { END_YOUR_TURN } from "../cards/ask-user";
import type { TreeClose } from "../close/tree-close";
import type { ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import { mayAskToClose } from "./closing-card";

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
      const started = records.listTrees({ driverId: threadId });
      if (started.length === 0) {
        return toolError(
          "You started no other sessions. Just tell the user what you did: they close this one.",
        );
      }
      const head = records.getThread(threadId);
      if (head !== undefined && !mayAskToClose(head, started)) {
        return toolError(
          "The user put this card away and no session started since. Say it in your answer instead: " +
            "they close this session when they want to.",
        );
      }
      records.updateThread({ id: threadId, patch: { pendingCompletion: summary } });
      return toolText(`The user is asked to confirm. ${END_YOUR_TURN}`);
    },
  });
}

export interface FeatureCompleteAnswers {
  /** The head's tree is closed as done. */
  confirm(threadId: ThreadId, requestId: CompleteRequest["requestId"]): Promise<void>;
  /** The card goes, and the session stays open. */
  dismiss(threadId: ThreadId): Promise<void>;
}

/** What the user answers on the card, whether the agent or canopy asks. */
export function createFeatureCompleteAnswers({
  records,
  close,
  cardOf,
  now,
}: {
  records: Pick<ThreadRecords, "getThread" | "updateThread">;
  close: Pick<TreeClose, "close">;
  /** The summary the card of the session shows now. */
  cardOf: (threadId: ThreadId) => Promise<string | undefined>;
  now: () => number;
}): FeatureCompleteAnswers {
  const mustAsk = async (threadId: ThreadId): Promise<void> => {
    if (records.getThread(threadId) === undefined) throw notFound(`No thread ${threadId}`);
    if ((await cardOf(threadId)) === undefined) {
      throw conflict("This session does not say that everything is finished.");
    }
  };
  const answered = (threadId: ThreadId): void => {
    records.updateThread({
      id: threadId,
      patch: { pendingCompletion: null, completionDismissedAt: now() },
    });
  };
  return {
    async confirm(threadId, requestId) {
      await mustAsk(threadId);
      const result = await close.close({ threadId, requestId, outcome: "done" });
      if (result.kind === "not_found") throw notFound(result.message);
      if (result.kind !== "closed") throw conflict(result.message);
      answered(threadId);
    },
    async dismiss(threadId) {
      await mustAsk(threadId);
      answered(threadId);
    },
  };
}
