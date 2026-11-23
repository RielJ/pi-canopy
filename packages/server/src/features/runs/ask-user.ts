/**
 * `ask_user({ question })` (spec §12.3): in the default `ask_user` Needs-you mode, a thread shows
 * Needs you only when the agent calls this tool. The question is in the call's arguments, which the
 * transcript shows; the result tells the model to stop, and `control.terminate` ends the run
 * without another request (`ToolControl.terminate`, pi-durable `dist/harness/types.d.ts:137-140`)
 * when every call of the round asks for it.
 *
 * The run tracker (`run-tracker.ts`) sets `needsYou: "ask_user"` when this tool's result is stored
 * and clears it when the next user input is placed.
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { z } from "zod";
import { toolParameters } from "./tools/schema";

export const ASK_USER_TOOL_NAME = "ask_user";

const AskUserArgs = z.strictObject({
  question: z
    .string()
    .trim()
    .min(1)
    .describe("The question for the user: one short, specific question they can answer."),
});

const RESULT_TEXT =
  "The user sees your question. Stop here and do not answer it yourself; their reply arrives as the next message.";

export function createAskUserTool(): ToolRegistration {
  return defineTool({
    name: ASK_USER_TOOL_NAME,
    description:
      "Ask the user a question when you cannot continue without their decision or information. " +
      "Ends your turn; the thread shows Needs you until they reply.",
    parameters: toolParameters(AskUserArgs),
    // No side effects: rerunning after a restart only produces the same result.
    replay: "safe",
    execute: async (rawArgs) => {
      const args = AskUserArgs.safeParse(rawArgs);
      if (!args.success) {
        return { output: [{ type: "text", text: z.prettifyError(args.error) }], isError: true };
      }
      return {
        output: [{ type: "text", text: RESULT_TEXT }],
        details: { question: args.data.question },
        control: { terminate: true },
      };
    },
  });
}
