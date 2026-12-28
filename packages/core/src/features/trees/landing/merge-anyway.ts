/** `merge_anyway`: a lead merges a node's work although the project's checks fail on it. */
import { z } from "zod";
import type { ChildNotes } from "../children/child-notes";
import type { ChildScheduler } from "../children/scheduler";
import { openTarget } from "../children/subtree";
import { nodeLabel } from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import type { CheckRecords } from "./check-records";

export function createMergeAnywayTool({
  records,
  notes,
  checks,
  scheduler,
}: {
  records: ThreadRecords;
  notes: Pick<ChildNotes, "count">;
  checks: Pick<CheckRecords, "force">;
  scheduler: Pick<ChildScheduler, "kick">;
}): NodeTool {
  return defineNodeTool({
    name: "merge_anyway",
    description:
      "Merge the work of a node below you although the project's checks fail on it. Only for a " +
      "node that reported done and whose checks failed. The reason is kept.",
    args: z.strictObject({
      threadId: z.string().trim().min(1).describe("The node: its number, such as 3, or its id."),
      reason: z.string().trim().min(1).describe("Why the failing check does not matter here."),
    }),
    execute({ threadId: ref, reason }, { threadId }) {
      const found = openTarget({ records, editorId: threadId, ref });
      if (!found.ok) return toolError(found.error);
      const { target } = found.value;
      if (target.reportedAt === null || target.reportResult === "blocked") {
        return toolError(`${nodeLabel(target)} has not reported done.`);
      }
      if (notes.count(target.id, "check") === 0) {
        return toolError(`No check failed on the work of ${nodeLabel(target)}.`);
      }
      checks.force(target.id, reason);
      return {
        ...toolText(
          `${nodeLabel(target)} is merged without its checks as soon as it is quiet, and is done ` +
            "then.",
        ),
        afterCommit: async () => scheduler.kick(target.treeId),
      };
    },
  });
}
