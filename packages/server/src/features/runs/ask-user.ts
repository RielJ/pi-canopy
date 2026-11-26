/**
 * `ask_user` (spec §12.3): in the default `ask_user` Needs-you mode, a thread shows Needs you only
 * when the agent calls this tool. It takes a single `{ question }` (legacy) or `{ questions }` with
 * answer options, the shape of the pi CLI's `ask_user_question` (`@pi-canopy/shared/threads/ask-user`).
 * The parsed arguments go in `details`, which the web card renders as answer buttons; the result
 * tells the model to stop, and `control.terminate` ends the run without another request
 * (`ToolControl.terminate`, pi-durable `dist/harness/types.d.ts:137-140`) when every call of the
 * round asks for it.
 *
 * The same tool is registered as `ask_user_question` too, so skills written for the pi CLI work.
 * The canopy and build extensions come after the pi extensions dispatcher in the agent's
 * extension order, and the harness keeps the last extension's tool of a name, so this one replaces
 * the CLI extension's terminal-UI tool of that name (`resolveAgent`, pi-durable
 * `dist/harness/agent.js:228-231`).
 *
 * The run tracker (`run-tracker.ts`) sets `needsYou: "ask_user"` when either name's result is
 * stored and clears it when the next user input is placed.
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  ASK_USER_TOOL_NAMES,
  AskUserArgsSchema,
  type AskUserToolName,
} from "@pi-canopy/shared/threads/ask-user";
import { z } from "zod";
import type { QuestionRoute } from "@/features/threads/lifecycle/escalation";
import { toolParameters } from "./tools/schema";

const RESULT_TEXT =
  "The user sees your question. Stop here and do not answer it yourself; their reply arrives as the next message.";

export const ASK_USER_DESCRIPTION =
  "Ask the user when you cannot continue without their decision or information. " +
  "Ends your turn; the thread shows Needs you until they reply. " +
  "Whenever the answer is a choice, pass `questions` with 2-4 options per question: " +
  'put the recommended option first and end its label with " (Recommended)". ' +
  "The user can always type their own answer instead, so never add an 'other' option. " +
  "Use a single `question` only for an open-ended question.";

/**
 * Thread-structure FR-E1: posts a `for: "parent"` question on the asking node's parent. Read per
 * call; undefined (tests without the threads feature) routes nothing.
 */
export type RouteQuestion = () => QuestionRoute | undefined;

function createTool(name: AskUserToolName, route: RouteQuestion): ToolRegistration {
  return defineTool({
    name,
    description: ASK_USER_DESCRIPTION,
    parameters: toolParameters(AskUserArgsSchema),
    // A rerun after a restart routes with the same request id, so it posts nothing twice.
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = AskUserArgsSchema.safeParse(rawArgs);
      if (!args.success) {
        return { output: [{ type: "text", text: z.prettifyError(args.error) }], isError: true };
      }
      await route()?.({
        threadId: String(api.conversationId),
        asked: args.data,
        callId: api.callId,
        api,
      });
      return {
        output: [{ type: "text", text: RESULT_TEXT }],
        details: args.data,
        control: { terminate: true },
      };
    },
  });
}

/** One registration per name: `ask_user` and `ask_user_question`. */
export function createAskUserTools(route: RouteQuestion = () => undefined): ToolRegistration[] {
  return ASK_USER_TOOL_NAMES.map((name) => createTool(name, route));
}
