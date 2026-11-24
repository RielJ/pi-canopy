/**
 * `suggest_tags({ tags })` (FR-11a): the agent adds tags to its own thread's `suggestedTags`. Tags
 * the thread already has, already suggested, or the user dismissed are skipped. Offered in discuss
 * and build mode. Replay-safe: a rerun finds the tags already suggested and adds nothing.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  SUGGEST_TAGS_TOOL_NAME,
  SuggestTagsArgsSchema,
  type SuggestTagsResult,
} from "@pi-canopy/shared/threads/agent-tools";
import { z } from "zod";
import { ThreadDocs } from "../thread-docs";
import type { ThreadProjection } from "../views/projection";
import { suggestTags } from "./tag-edits";

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(SuggestTagsArgsSchema, { io: "input" });
  return rest;
}

function resultText({ added, skipped }: SuggestTagsResult): string {
  const parts = [added.length === 0 ? "No tags added." : `Suggested: ${added.join(", ")}.`];
  if (skipped.length > 0) parts.push(`Skipped (already set or dismissed): ${skipped.join(", ")}.`);
  return parts.join(" ");
}

/** `projection` is called only when the tool runs, after the threads feature built it. */
export function createSuggestTagsTool({
  projection,
  context,
}: {
  projection: () => ThreadProjection;
  context: Context;
}): ToolRegistration {
  return defineTool({
    name: SUGGEST_TAGS_TOOL_NAME,
    description:
      "Suggest tags for this thread. The user sees them and can accept or dismiss each one.",
    parameters: parameters(),
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = SuggestTagsArgsSchema.safeParse(rawArgs);
      if (!args.success) {
        return { output: [{ type: "text", text: z.prettifyError(args.error) }], isError: true };
      }
      const threadId = String(api.conversationId);
      const thread = projection().thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) {
        return { output: [{ type: "text", text: "This thread has no row." }], isError: true };
      }
      const result = await api.commit(async (tx) => {
        const row = await tx.doc(ThreadDocs, threadId, thread.doc);
        const change = suggestTags(row, args.data.tags);
        if (change.result.added.length > 0) Object.assign(row, change.fields);
        return change.result;
      }, context);
      return {
        output: [{ type: "text", text: resultText(result) }],
        details: result satisfies SuggestTagsResult,
      };
    },
  });
}
