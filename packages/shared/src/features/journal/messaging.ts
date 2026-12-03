/**
 * Node messaging (tree workflow C5a): `ask` waits for an answer, `reply` answers an open ask, and
 * `send` passes information without waking anyone. The server routes every message; there is no
 * broker. Questions for the user still use `ask_user`, which renders the answer card; an `ask` to
 * the user (`to: "you"`, or a `product`, `secret` or `permission` kind) ends the turn the same way.
 */
import { z } from "zod";
import { AskKindSchema, JOURNAL_TEXT_MAX } from "./journal";

export const ASK_TOOL_NAME = "ask";
export const REPLY_TOOL_NAME = "reply";
export const SEND_TOOL_NAME = "send";

/** An ask between nodes waits this long before the server hands it to the asker's parent. */
export const ASK_TIMEOUT_MS = 10 * 60_000;

/** Asks from one node to one other node per build request; later ones go to the parent. */
export const ASKS_PER_PAIR = 3;

/** Longest question, answer or message text. The journal keeps the first 400 characters. */
export const MESSAGE_TEXT_MAX = 4_000;

const MessageText = z.string().trim().min(1).max(MESSAGE_TEXT_MAX);

/** The target a feature HEAD uses for its driver (multi-tree Grow FR-X1). */
export const DRIVER_TARGET = "driver";

/**
 * Who a message goes to: `"parent"`, `"you"` (the user), `"driver"` (a feature HEAD's driver,
 * multi-tree Grow FR-X1), a node's id or title from the roster in your context (a HEAD's roster
 * also lists its driver's other trees), or `{ ownerOf: path }` for the node that owns or last
 * changed a file.
 */
export const MessageTargetSchema = z.union([
  z.string().trim().min(1).max(200),
  z.strictObject({ ownerOf: z.string().trim().min(1).max(JOURNAL_TEXT_MAX) }),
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

export const ReplyArgsSchema = z.strictObject({
  askId: z.string().trim().min(1).max(300).describe("The ask id from the question you received."),
  answer: MessageText.describe("Your answer. It cannot ask a question back."),
});
export type ReplyArgs = z.infer<typeof ReplyArgsSchema>;

export const SendArgsSchema = z.strictObject({
  to: MessageTargetSchema.describe(
    'Who reads it: "parent", "you", "driver", a node id or title from the roster, or ' +
      "{ ownerOf: <path> }.",
  ),
  text: MessageText.describe("What the other node should know. Nobody is woken for it."),
});
export type SendArgs = z.infer<typeof SendArgsSchema>;

/** The `details` of an `ask` that went to the user: the turn ended, as after `ask_user`. */
export const UserAskDetailsSchema = z.strictObject({
  routedTo: z.literal("you"),
  askId: z.string().min(1),
  question: z.string().min(1),
  /** Why it went to the user when `to` named someone else. */
  reason: z.string().optional(),
});
export type UserAskDetails = z.infer<typeof UserAskDetailsSchema>;

/**
 * The `details` of an answered `ask`: who answered and the bare answer, for the asker's transcript.
 * The model reads the result text instead, which adds a header and the tree journal digest.
 */
export const AskAnsweredDetailsSchema = z.strictObject({
  answeredBy: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("node"),
      threadId: z.string().min(1),
      shortId: z.string().min(1),
      title: z.string(),
    }),
    z.strictObject({ kind: z.literal("you") }),
  ]),
  /** Quoted from a Done node's records; the node was not woken. */
  fromRecords: z.literal(true).optional(),
  answer: z.string(),
});
export type AskAnsweredDetails = z.infer<typeof AskAnsweredDetailsSchema>;

/** True for an `ask` result that went to the user (the turn ended on it). */
export function isUserAskResult(toolName: string, details: unknown): boolean {
  return toolName === ASK_TOOL_NAME && UserAskDetailsSchema.safeParse(details).success;
}

/** The ask id: the asking thread and the tool call. Thread ids hold no `:`. */
export function askIdOf(askerId: string, callId: string): string {
  return `${askerId}:${callId}`;
}

/** The asking thread of an ask id; undefined for one that is not an ask id. */
export function askerOf(askId: string): string | undefined {
  const at = askId.indexOf(":");
  return at <= 0 ? undefined : askId.slice(0, at);
}

/**
 * C5b: the ask a node is parked on, as its graph node carries it. The user can answer it in the
 * recipient's place (`POST /threads/:id/ask-answer`).
 */
export const OpenAskViewSchema = z.object({
  askId: z.string().min(1),
  question: z.string(),
  kind: AskKindSchema,
  /** The node that answers now. */
  toId: z.string().min(1),
  toTitle: z.string(),
});
export type OpenAskView = z.infer<typeof OpenAskViewSchema>;
