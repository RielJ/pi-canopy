/**
 * `write_summary({ summary })` (spec FR-16): stores the branch result and makes the branch Done in
 * one commit with the group settling (`completeInTx`). Registered `deferred`, so the model is
 * offered it only on a branch whose completion turn added it to `modelTools`
 * (`startCompletionInTx`); a call outside a completion turn is refused anyway.
 *
 * Replay-safe: rerunning after a restart finds the branch Done with the same summary and changes
 * nothing. `control.terminate` ends the completion run after the call, as `ask_user` does.
 */
import {
  defineTool,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  WRITE_SUMMARY_TOOL_NAME,
  WriteSummaryArgsSchema,
  type WriteSummaryResult,
} from "@pi-canopy/shared/threads/agent-tools";
import { z } from "zod";

/** Completes the calling branch through the tool call's own commit and conversation handles. */
export type WriteSummaryHandler = (input: {
  readonly threadId: string;
  readonly summary: string;
  readonly api: Pick<ToolExecutionApi, "commit" | "conversation">;
}) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(WriteSummaryArgsSchema, { io: "input" });
  return rest;
}

export function createWriteSummaryTool(handle: () => WriteSummaryHandler): ToolRegistration {
  return defineTool({
    name: WRITE_SUMMARY_TOOL_NAME,
    description:
      "Store this branch's result summary and mark the branch Done. Use it only when asked to " +
      "complete the branch.",
    parameters: parameters(),
    deferred: true,
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = WriteSummaryArgsSchema.safeParse(rawArgs);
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
        output: [{ type: "text", text: "Summary stored. The branch is Done." }],
        details: { summary: args.data.summary } satisfies WriteSummaryResult,
        control: { terminate: true },
      };
    },
  });
}
