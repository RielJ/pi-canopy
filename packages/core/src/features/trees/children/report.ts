/**
 * `report`: a node tells its parent what it did. After `done` the node is done once it is quiet
 * (`settle.ts`). After `blocked` it stays open until a message reaches it (`unblock.ts`).
 */
import { MESSAGE_TEXT_MAX } from "@pi-canopy/shared/canopy-tools/messaging";
import { z } from "zod";
import { idAndTitle, reportText } from "../messages/node-texts";
import { ReportResultSchema, type ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import { owedBy } from "./hand-over";
import type { ChildScheduler } from "./scheduler";

export const ReportArgsSchema = z.strictObject({
  result: ReportResultSchema.describe(
    "done: your brief is finished, so your work lands and what waits for you starts. " +
      "blocked: you cannot finish it; nothing lands, and your parent helps you or changes the plan.",
  ),
  text: z
    .string()
    .trim()
    .min(1)
    .max(MESSAGE_TEXT_MAX)
    .describe(
      "Markdown. What you did or found, what is left, and what your parent needs to decide. " +
        "Paths, commands and ids in `code`. When you are blocked: what stops you, and what would " +
        "help.",
    ),
  notChecked: z
    .array(z.string().trim().min(1).max(300))
    .max(20)
    .optional()
    .describe(
      "What you did not check or could not verify, one short line each. Your parent and the nodes " +
        "that build on your work read it.",
    ),
});

export function createReportTool({
  records,
  outbox,
  scheduler,
  now = Date.now,
}: {
  records: Pick<ThreadRecords, "getThread" | "listThreads" | "updateThread">;
  outbox: Pick<NodeOutbox, "post">;
  scheduler: Pick<ChildScheduler, "kick">;
  now?: () => number;
}): NodeTool {
  return defineNodeTool({
    name: "report",
    description:
      "Tell your parent what you did, found or need. Call it when your brief is done or you " +
      "cannot go on, not for every step. With result `done` you are done as soon as your turn and " +
      "your background work end. With `blocked` you stay open: end your turn, and report again " +
      "after the next message you get.",
    args: ReportArgsSchema,
    execute({ result, text, notChecked = [] }, { threadId, key }) {
      const me = records.getThread(threadId);
      const parent = me?.parentId == null ? undefined : records.getThread(me.parentId);
      if (me === undefined || parent === undefined) return toolError("This node has no parent.");
      const owed = result === "done" ? owedBy(records, me) : [];
      if (owed.length > 0) {
        const list = owed.map(({ to, need }) => `- ${idAndTitle(to)}: ${need}`).join("\n");
        return toolError(
          `Not sent: other nodes still wait for something from you.\n${list}\nGive each its thing ` +
            "with `hand_over`, or say there why you `cannot`. Then report again.",
        );
      }
      records.updateThread({
        id: me.id,
        patch: { reportedAt: now(), reportResult: result, report: text, notChecked },
      });
      outbox.post({
        key: `report:${key}`,
        threadId: parent.id,
        text: reportText(me, { result, text, notChecked, doneWhen: me.doneWhen }),
      });
      return {
        ...toolText(`Sent to ${idAndTitle(parent)}.`),
        afterCommit: async () => scheduler.kick(me.treeId),
      };
    },
  });
}
