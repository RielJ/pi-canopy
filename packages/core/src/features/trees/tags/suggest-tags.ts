/** `suggest_tags`: a node proposes tags for its own thread; the user accepts or dismisses each. */
import { TagListInputSchema } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import { suggestTags } from "./tag-edits";

export function createSuggestTagsTool({
  records,
}: {
  records: Pick<ThreadRecords, "getThread" | "updateThread">;
}): NodeTool {
  return defineNodeTool({
    name: "suggest_tags",
    description:
      "Suggest tags for this thread. The user sees them and can accept or dismiss each one.",
    args: z.strictObject({
      tags: TagListInputSchema.describe(
        "Short lowercase words joined by -, for example graph-layout. At most 8.",
      ),
    }),
    execute({ tags }, { threadId }) {
      const thread = records.getThread(threadId);
      if (thread === undefined) return toolError("This node is gone.");
      const { added, skipped, suggestedTags } = suggestTags(thread, tags);
      if (added.length > 0) records.updateThread({ id: threadId, patch: { suggestedTags } });
      return toolText(
        [
          added.length === 0 ? "No tags added." : `Suggested: ${added.join(", ")}.`,
          ...(skipped.length === 0
            ? []
            : [
                `Skipped (already set, suggested or dismissed, or too many): ${skipped.join(", ")}.`,
              ]),
        ].join(" "),
      );
    },
  });
}
