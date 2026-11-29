/**
 * `roll_up({ summary })` (thread-structure FR-L2): a sub-head of a HEAD-led feature is Done with
 * its area's summary, and the summary reaches its parent (`rollUpInTx`). Registered `deferred`:
 * the settle of the sub-head's own children adds it to the sub-head's `modelTools`.
 *
 * Replay-safe: a rerun finds the sub-head Done with the same summary and changes nothing.
 */
import {
  defineTool,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { ROLL_UP_TOOL_NAME, RollUpArgsSchema } from "@pi-canopy/shared/threads/agent-tools";
import { z } from "zod";

/** Rolls up the calling sub-head through the tool call's own commit and conversation handles. */
export type RollUpHandler = (input: {
  readonly threadId: string;
  readonly summary: string;
  readonly api: Pick<ToolExecutionApi, "commit" | "conversation">;
}) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(RollUpArgsSchema, { io: "input" });
  return rest;
}

export function createRollUpTool(handle: () => RollUpHandler): ToolRegistration {
  return defineTool({
    name: ROLL_UP_TOOL_NAME,
    description:
      "HEAD and sub-heads only: send your area's summary to your parent and mark this thread Done. Use it only when your " +
      "children's results meet your area's acceptance bar.",
    parameters: parameters(),
    deferred: true,
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = RollUpArgsSchema.safeParse(rawArgs);
      if (!args.success) {
        return { output: [{ type: "text", text: z.prettifyError(args.error) }], isError: true };
      }
      const result = await handle()({
        threadId: String(api.conversationId),
        summary: args.data.summary,
        api,
      });
      if (!result.ok) {
        return { output: [{ type: "text", text: result.message }], isError: true };
      }
      return {
        output: [{ type: "text", text: "Roll-up sent. This thread is Done." }],
        details: { summary: args.data.summary },
        control: { terminate: true },
      };
    },
  });
}
