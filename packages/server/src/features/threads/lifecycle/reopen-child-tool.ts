/**
 * `reopen_child({ threadId, tag, feedback })` (thread-structure FR-R1, FR-R2): a Discuss judge
 * reopens a Done Build node below it that failed its judgment. The handler is `judge.ts`.
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  REOPEN_CHILD_TOOL_NAME,
  ReopenChildArgsSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import { MAX_REOPENS } from "@pi-canopy/shared/threads/thread-doc";
import { z } from "zod";
import type { ReopenChildHandler } from "./judge";

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(ReopenChildArgsSchema, { io: "input" });
  return rest;
}

export function createReopenChildTool(handle: () => ReopenChildHandler): ToolRegistration {
  return defineTool({
    name: REOPEN_CHILD_TOOL_NAME,
    description:
      "HEAD and sub-heads only: reopen a Done Build node below you that fails your judgment, with one failure tag and " +
      `feedback it can act on. A node is reopened at most ${MAX_REOPENS} times; the next failure, ` +
      "or the same tag twice, stops it for the user instead.",
    parameters: parameters(),
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = ReopenChildArgsSchema.safeParse(rawArgs);
      if (!args.success) {
        return { output: [{ type: "text", text: z.prettifyError(args.error) }], isError: true };
      }
      const result = await handle()({
        threadId: String(api.conversationId),
        childId: args.data.threadId,
        tag: args.data.tag,
        feedback: args.data.feedback,
        callId: api.callId,
        api,
      });
      if (!result.ok) return { output: [{ type: "text", text: result.message }], isError: true };
      const text =
        result.stopped === null
          ? `Reopened "${result.title}". It gets your feedback and builds again.`
          : `Not reopened: "${result.title}" stopped (${
              result.stopped === "looping" ? "the same failure twice" : "no reopens left"
            }). The user decides; do not wait on it.`;
      return { output: [{ type: "text", text }] };
    },
  });
}
