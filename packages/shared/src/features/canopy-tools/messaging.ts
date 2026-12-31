/**
 * Node messaging: `ask` waits for an answer, `reply` answers an open ask, `withdraw_question` takes
 * back a question of the node's own, and `send` passes information without waking anyone. The server
 * routes every message. Questions for the user still use `ask_user`.
 */
import { z } from "zod";
import { AskKindSchema } from "../cards/cards";

export const ASK_TOOL_NAME = "ask";
export const REPLY_TOOL_NAME = "reply";
export const SEND_TOOL_NAME = "send";
export const WITHDRAW_QUESTION_TOOL_NAME = "withdraw_question";

/** Longest question, answer or message text. */
export const MESSAGE_TEXT_MAX = 4_000;

/** Longest `ownerOf` path; the tree journal keeps its text this short. */
const OWNER_PATH_MAX = 400;

const MessageText = z.string().trim().min(1).max(MESSAGE_TEXT_MAX);

/**
 * Who a message goes to: `"parent"`, `"you"` (the user), `"driver"` (a feature HEAD's driver), a
 * node's id or title from the roster, or `{ ownerOf: path }` for the node that owns or last changed
 * a file.
 */
export const MessageTargetSchema = z.union([
  z.string().trim().min(1).max(200),
  z.strictObject({ ownerOf: z.string().trim().min(1).max(OWNER_PATH_MAX) }),
]);
export type MessageTarget = z.infer<typeof MessageTargetSchema>;

export const AskArgsSchema = z.strictObject({
  to: MessageTargetSchema.describe(
    'Who answers: "parent", "you" (the user), "driver" (a HEAD\'s driver), a node id or title ' +
      "from the roster, or { ownerOf: <path> } for the node that owns or last changed that file.",
  ),
  kind: AskKindSchema.describe(
    "brief: what your task means. code: how something another node built works. product, " +
      "secret, permission: always go to the user.",
  ),
  question: MessageText.describe(
    "Markdown. First line: the question in one sentence. Then only the context the answerer " +
      "needs, as a few short bullets; paths, commands and ids in `code`.",
  ),
  escalate: z
    .boolean()
    .optional()
    .describe("true after a cheap answer was not enough; say in the question what was missing."),
});
export type AskArgs = z.infer<typeof AskArgsSchema>;

const ASK_SENT = /^The question \(id `[^`]+`\) was sent to (?:the user|"(.*)")\. /;

/** Starts the result of `ask`. `to` is the title of the node that got it; null is the user. */
export function askSentText({ id, to }: { readonly id: string; readonly to: string | null }) {
  return `The question (id \`${id}\`) was sent to ${to === null ? "the user" : `"${to}"`}. `;
}

/** Who got the question, from a result that starts with `askSentText`. */
export function askSentTo(result: string): { readonly to: string | null } | undefined {
  const sent = ASK_SENT.exec(result);
  return sent === null ? undefined : { to: sent[1] ?? null };
}

/** Files that go along with an answer or a hand-over. */
export const HandFilesSchema = z
  .array(z.string().trim().min(1).max(1000))
  .min(1)
  .max(20)
  .describe(
    "Paths of files to send along, from the folder you work in or the shared folder. The other " +
      "node gets its own read-only copies. Files only, no folders.",
  );

export const ReplyArgsSchema = z.strictObject({
  askId: z.string().trim().min(1).max(300).describe("The ask id from the question you received."),
  answer: MessageText.describe("Your answer. It cannot ask a question back."),
  files: HandFilesSchema.optional(),
});
export type ReplyArgs = z.infer<typeof ReplyArgsSchema>;

export const WithdrawQuestionArgsSchema = z.strictObject({
  askId: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .describe("The id of your open question, from the result of `ask` or `ask_user`."),
});
export type WithdrawQuestionArgs = z.infer<typeof WithdrawQuestionArgsSchema>;

export const SendArgsSchema = z.strictObject({
  to: MessageTargetSchema.describe(
    'Who reads it: "parent", "you", "driver", a node id or title from the roster, or ' +
      "{ ownerOf: <path> }.",
  ),
  text: MessageText.describe("What the other node should know. Nobody is woken for it."),
});
export type SendArgs = z.infer<typeof SendArgsSchema>;

/** The ask a node is parked on, as its graph node carries it. */
export const OpenAskViewSchema = z.object({
  askId: z.string().min(1),
  question: z.string(),
  kind: AskKindSchema,
  /** The node that answers now. */
  toId: z.string().min(1),
  toTitle: z.string(),
});
export type OpenAskView = z.infer<typeof OpenAskViewSchema>;
