/**
 * Tree workflow C5a: the `ask`, `reply` and `send` tools, for every node of a tree. They hold no
 * logic of their own: {@link Messaging} routes each call. `ask` parks its call on the open ask's
 * signal key (`ask-signal.ts`) and runs again when it is answered, cancelled or times out.
 *
 * Replay-safe: every write takes an id from the call, and the ask's target is memoized.
 */
import {
  defineTool,
  type ToolExecutionResult,
  type ToolPark,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  ASK_TOOL_NAME,
  AskArgsSchema,
  REPLY_TOOL_NAME,
  ReplyArgsSchema,
  SEND_TOOL_NAME,
  SendArgsSchema,
} from "@pi-canopy/shared/journal/messaging";
import { z } from "zod";
import { type AskCheckpoint, NodeAskSignal, nodeAskKey } from "./ask-signal";
import type { AskOutcome, Messaging } from "./messaging";

function parameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return rest;
}

function text(value: string, isError = false): ToolExecutionResult {
  return { output: [{ type: "text", text: value }], isError };
}

/** The tool's return for an ask's next step. */
export function askResult(outcome: AskOutcome): ToolExecutionResult | ToolPark {
  switch (outcome.kind) {
    case "error":
      return text(outcome.text, true);
    case "answered":
      return outcome.details === undefined
        ? text(outcome.text)
        : { output: [{ type: "text", text: outcome.text }], details: outcome.details };
    case "you":
      return {
        output: [{ type: "text", text: outcome.text }],
        details: outcome.details,
        control: { terminate: true },
      };
    case "park": {
      const checkpoint: AskCheckpoint =
        outcome.until === undefined
          ? { key: outcome.key }
          : { key: outcome.key, until: outcome.until };
      return {
        sleep: {
          checkpoint,
          ...(outcome.until === undefined ? {} : { until: outcome.until }),
          signals: [NodeAskSignal.key(nodeAskKey(outcome.key))],
        },
      };
    }
  }
}

export const ASK_DESCRIPTION =
  "Ask another node of this tree, your parent, or the user a question, and wait for the answer. " +
  'to: "parent", "you", a node id or title from the tree roster, or { ownerOf: <path> }. ' +
  "product, secret and permission questions always go to the user and end your turn. " +
  "A node that does not answer in 10 minutes hands your question to your parent. " +
  "One open ask at a time; check tree_recall first, the answer may be recorded.";

export function createMessagingTools(messaging: () => Messaging): ToolRegistration[] {
  return [
    defineTool({
      name: ASK_TOOL_NAME,
      description: ASK_DESCRIPTION,
      parameters: parameters(AskArgsSchema),
      replay: "safe",
      execute: async (rawArgs, api) => {
        if (api.checkpoint !== undefined) {
          return askResult(await messaging().resume({ checkpoint: api.checkpoint, api }));
        }
        const args = AskArgsSchema.safeParse(rawArgs);
        if (!args.success) return text(z.prettifyError(args.error), true);
        return askResult(await messaging().ask({ args: args.data, api }));
      },
    }),
    defineTool({
      name: REPLY_TOOL_NAME,
      description:
        "Answer a question another node asked you, by its ask id. The answer goes straight back " +
        "to the asker. It cannot ask a question back.",
      parameters: parameters(ReplyArgsSchema),
      replay: "safe",
      execute: async (rawArgs, api) => {
        const args = ReplyArgsSchema.safeParse(rawArgs);
        if (!args.success) return text(z.prettifyError(args.error), true);
        const result = await messaging().reply({ ...args.data, api });
        return text(result.text, !result.ok);
      },
    }),
    defineTool({
      name: SEND_TOOL_NAME,
      description:
        "Tell another node, your parent or the user something they should know, without waiting. " +
        "A running node gets it after its current step. An idle node below you (your child or " +
        "deeper) runs a turn to act on it, even one waiting on the user; any other idle node " +
        "reads it at its next turn. Use it to unblock a node you lead.",
      parameters: parameters(SendArgsSchema),
      replay: "safe",
      execute: async (rawArgs, api) => {
        const args = SendArgsSchema.safeParse(rawArgs);
        if (!args.success) return text(z.prettifyError(args.error), true);
        const result = await messaging().send({ ...args.data, api });
        return text(result.text, !result.ok);
      },
    }),
  ];
}
