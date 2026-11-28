/**
 * C5b: how the asker's own `ask`, `send` and `reply` calls read in its transcript. Each is one quiet
 * line ("Asked Docs") that opens to the text and the answer, instead of a "Ran …" tool row.
 */
import {
  ASK_TOOL_NAME,
  AskArgsSchema,
  type MessageTarget,
  REPLY_TOOL_NAME,
  ReplyArgsSchema,
  SEND_TOOL_NAME,
  SendArgsSchema,
  UserAskDetailsSchema,
} from "@pi-canopy/shared/journal/messaging";
import type { AskUserArgs } from "@pi-canopy/shared/threads/ask-user";
import {
  type ToolCallPart,
  type ToolResultMessage,
  toolResultText,
} from "../transcript/transcript-model";

export type NodeMessage = {
  /** "Asked Docs", "Sent to the parent", "Replied". */
  readonly label: string;
  /** The question, message or answer the node wrote. */
  readonly text: string;
  /** An ask's answer, once it arrived. */
  readonly answer?: string;
};

export function isNodeMessageTool(name: string): boolean {
  return name === ASK_TOOL_NAME || name === SEND_TOOL_NAME || name === REPLY_TOOL_NAME;
}

function targetName(to: MessageTarget): string {
  if (typeof to !== "string") return `the owner of ${to.ownerOf}`;
  return to === "parent" ? "the parent" : to;
}

/**
 * An `ask` that went to the user ends the turn like `ask_user`, so it gets the same question card.
 * Undefined for any other call or result.
 */
export function userAskOf(
  call: ToolCallPart,
  result: ToolResultMessage | undefined,
): AskUserArgs | undefined {
  if (call.name !== ASK_TOOL_NAME || result === undefined || result.isError) return undefined;
  const routed = UserAskDetailsSchema.safeParse(result.details);
  return routed.success ? { question: routed.data.question } : undefined;
}

/**
 * The line a messaging call shows. Undefined for other tools, unparsable arguments, a failed call
 * (its error stays visible in the tool block) and an ask that went to the user.
 */
export function nodeMessageOf(
  call: ToolCallPart,
  result: ToolResultMessage | undefined,
): NodeMessage | undefined {
  if (result?.isError === true || userAskOf(call, result) !== undefined) return undefined;
  switch (call.name) {
    case ASK_TOOL_NAME: {
      const args = AskArgsSchema.safeParse(call.arguments);
      if (!args.success) return undefined;
      const to = targetName(args.data.to);
      return result === undefined
        ? { label: `Asking ${to}`, text: args.data.question }
        : { label: `Asked ${to}`, text: args.data.question, answer: toolResultText(result) };
    }
    case SEND_TOOL_NAME: {
      const args = SendArgsSchema.safeParse(call.arguments);
      return args.success
        ? { label: `Sent to ${targetName(args.data.to)}`, text: args.data.text }
        : undefined;
    }
    case REPLY_TOOL_NAME: {
      const args = ReplyArgsSchema.safeParse(call.arguments);
      return args.success ? { label: "Replied", text: args.data.answer } : undefined;
    }
    default:
      return undefined;
  }
}
