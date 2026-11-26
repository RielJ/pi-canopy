/**
 * `answer_child({ threadId, answer })` (thread-structure FR-E1): a parent answers a child's question
 * that `ask_user` routed to it (`escalation.ts`). Refused unless the child is the caller's and is
 * waiting on a question. Replay-safe: the answer's request id comes from the call.
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  ANSWER_CHILD_TOOL_NAME,
  AnswerChildArgsSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import { z } from "zod";
import type { AnswerChildHandler } from "./escalation";

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(AnswerChildArgsSchema, { io: "input" });
  return rest;
}

export function createAnswerChildTool(handle: () => AnswerChildHandler): ToolRegistration {
  return defineTool({
    name: ANSWER_CHILD_TOOL_NAME,
    description:
      "Answer a question one of your child threads asked you. Use it only after a [Question from " +
      "your child] message, with that child's id.",
    parameters: parameters(),
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = AnswerChildArgsSchema.safeParse(rawArgs);
      if (!args.success) {
        return { output: [{ type: "text", text: z.prettifyError(args.error) }], isError: true };
      }
      const result = await handle()({
        threadId: String(api.conversationId),
        childId: args.data.threadId,
        answer: args.data.answer,
        callId: api.callId,
        api,
      });
      if (!result.ok) {
        return { output: [{ type: "text", text: result.message }], isError: true };
      }
      return { output: [{ type: "text", text: "Answer sent. The child continues with it." }] };
    },
  });
}
