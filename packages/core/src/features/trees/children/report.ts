/** `report`: a node tells its parent what it did. The node is done once it is quiet (`settle.ts`). */
import { MESSAGE_TEXT_MAX } from "@pi-canopy/shared/canopy-tools/messaging";
import { z } from "zod";
import { reportText } from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import type { ChildScheduler } from "./scheduler";

export const ReportArgsSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(MESSAGE_TEXT_MAX)
    .describe(
      "Markdown. What you did or found, what is left, and what your parent needs to decide. " +
        "Paths, commands and ids in `code`.",
    ),
});

export function createReportTool({
  records,
  outbox,
  scheduler,
  now = Date.now,
}: {
  records: Pick<ThreadRecords, "getThread" | "updateThread">;
  outbox: Pick<NodeOutbox, "post">;
  scheduler: Pick<ChildScheduler, "kick">;
  now?: () => number;
}): NodeTool {
  return defineNodeTool({
    name: "report",
    description:
      "Tell your parent what you did, found or need. Call it when your brief is done or you " +
      "cannot go on, not for every step: once you reported, you are done as soon as your turn " +
      "and your background work end.",
    args: ReportArgsSchema,
    execute({ text }, { threadId, key }) {
      const me = records.getThread(threadId);
      const parent = me?.parentId == null ? undefined : records.getThread(me.parentId);
      if (me === undefined || parent === undefined) return toolError("This node has no parent.");
      records.updateThread({ id: me.id, patch: { reportedAt: now(), report: text } });
      outbox.post({
        key: `report:${key}`,
        threadId: parent.id,
        text: reportText(me, text),
      });
      return {
        ...toolText(`Sent to "${parent.title}".`),
        afterCommit: async () => scheduler.kick(me.treeId),
      };
    },
  });
}
