/**
 * C5b: how the asker's own `ask`, `send` and `reply` calls read in its transcript. Each is one quiet
 * line ("Asked Docs") instead of a "Ran …" tool row; an answered ask also shows who answered and
 * the answer, and opens to the question.
 */
import {
  ASK_TOOL_NAME,
  AskArgsSchema,
  askSentTo,
  type MessageTarget,
  REPLY_TOOL_NAME,
  ReplyArgsSchema,
  SEND_TOOL_NAME,
  SendArgsSchema,
} from "@pi-canopy/shared/canopy-tools/messaging";
import type { AskUserArgs } from "@pi-canopy/shared/canopy-tools/ask-user";
import type { ToolCallView } from "@pi-canopy/shared/transcript/transcript-parts";
import { toolResultText } from "../transcript/transcript-model";

/** Who answered an ask: a node (linked by short id) or the user. */
export type Answerer =
  | {
      readonly kind: "node";
      readonly shortId: string;
      readonly title: string;
      /** Quoted from the Done node's records; the node was not woken. */
      readonly fromRecords: boolean;
    }
  | { readonly kind: "you" };

export type NodeMessage = {
  /** "Asked Docs", "Sent to the parent", "Replied". */
  readonly label: string;
  /** The question, message or answer the node wrote. */
  readonly text: string;
  /** An ask's answer, once it arrived, without the header and journal digest the model read. */
  readonly answer?: string;
  /** Who answered it, when the result says. */
  readonly answeredBy?: Answerer;
};

const DIGEST_START = "\n\n[Tree journal since your last turn]";
const RECORDS_HINT = "\n\nIf this is not enough, ask again with escalate: true";
const NODE_HEADER = /^\[Answer from "(.*)" \(thread:([^)\s]+)\)\]\n\n/;
const RECORDS_HEADER = /^\[Answer from the records of "(.*)" \(thread:([^)\s]+)\)[^\n]*\]\n\n/;
const USER_HEADER = /^\[Answer from the user\]\n\n/;

function cutAt(text: string, marker: string): string {
  const at = text.indexOf(marker);
  return at === -1 ? text : text.slice(0, at);
}

/** The answer and its answerer from an ask's result, read from the header the server puts on it. */
function answerOf(call: ToolCallView): Pick<NodeMessage, "answer" | "answeredBy"> {
  const text = cutAt(toolResultText(call), DIGEST_START);
  const records = RECORDS_HEADER.exec(text);
  if (records !== null) {
    const [header, title = "", shortId = ""] = records;
    return {
      answer: cutAt(text.slice(header.length), RECORDS_HINT),
      answeredBy: { kind: "node", shortId, title, fromRecords: true },
    };
  }
  const node = NODE_HEADER.exec(text);
  if (node !== null) {
    const [header, title = "", shortId = ""] = node;
    return {
      answer: text.slice(header.length),
      answeredBy: { kind: "node", shortId, title, fromRecords: false },
    };
  }
  const user = USER_HEADER.exec(text);
  if (user !== null) return { answer: text.slice(user[0].length), answeredBy: { kind: "you" } };
  return { answer: text };
}

export function isNodeMessageTool(name: string): boolean {
  return name === ASK_TOOL_NAME || name === SEND_TOOL_NAME || name === REPLY_TOOL_NAME;
}

function targetName(to: MessageTarget): string {
  if (typeof to !== "string") return `the owner of ${to.ownerOf}`;
  return to === "parent" ? "the parent" : to;
}

/**
 * An `ask` that went to the user ends the turn like `ask_user`, so it gets the same question card.
 * The server marks such a call `waiting` (Q3). Undefined for any other call.
 */
export function userAskOf(call: ToolCallView): AskUserArgs | undefined {
  if (call.name !== ASK_TOOL_NAME || call.status !== "waiting") return undefined;
  const args = AskArgsSchema.safeParse(call.args);
  return args.success ? { question: args.data.question } : undefined;
}

/**
 * The line a messaging call shows. Undefined for other tools, unparsable arguments, a failed call
 * (its error stays visible in the tool block) and an ask that went to the user.
 */
export function nodeMessageOf(call: ToolCallView): NodeMessage | undefined {
  if (call.status === "error" || userAskOf(call) !== undefined) return undefined;
  switch (call.name) {
    case ASK_TOOL_NAME: {
      const args = AskArgsSchema.safeParse(call.args);
      if (!args.success) return undefined;
      const to = targetName(args.data.to);
      const { question: text } = args.data;
      if (call.result === undefined) return { label: `Asking ${to}`, text };
      // Not always the node in `to`: one that cannot answer hands it on, at last to the user.
      const sent = askSentTo(toolResultText(call));
      if (sent !== undefined) return { label: `Asked ${sent.to ?? "you"}`, text };
      return { label: `Asked ${to}`, text, ...answerOf(call) };
    }
    case SEND_TOOL_NAME: {
      const args = SendArgsSchema.safeParse(call.args);
      return args.success
        ? { label: `Sent to ${targetName(args.data.to)}`, text: args.data.text }
        : undefined;
    }
    case REPLY_TOOL_NAME: {
      const args = ReplyArgsSchema.safeParse(call.args);
      return args.success ? { label: "Replied", text: args.data.answer } : undefined;
    }
    default:
      return undefined;
  }
}
