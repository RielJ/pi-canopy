/**
 * The texts canopy sends to nodes, and how the transcript shows each one. Writing and reading live
 * in this one file so they cannot drift apart.
 *
 * `readNodeText` only says what a text means. It does not prove who wrote it: a user can type
 * `[canopy]` too. Call it only for a message `sent-messages.ts` knows canopy sent.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { UserBody } from "@/features/transcript/user-rows";
import type { ThreadRecord } from "../records/thread-records";
import { readReviewText } from "../review/review-text";

export type NodeRef = {
  readonly id: ThreadId;
  readonly title: string;
  /** Absent: the node is gone. */
  readonly number?: number;
};

const CANOPY = "[canopy] ";

/** `#3 "Title" (id)`: how a text names a node. */
export const nodeName = ({ title, id, number }: NodeRef): string =>
  `${number === undefined ? "" : `#${number} `}"${title}" (${id})`;

/** `#3 "Title"`: how a tool names a node; every tool takes the number back. */
export const nodeLabel = ({ title, number }: Pick<ThreadRecord, "title" | "number">): string =>
  `#${number} "${title}"`;

/** The node a model wrote as `#3`, `3`, an id or `thread:<id>`; undefined for anything else. */
export function nodeByRef(nodes: readonly ThreadRecord[], ref: string): ThreadRecord | undefined {
  const bare = ref.trim().replace(/^thread:/, "");
  const number = /^#?(\d+)$/.exec(bare)?.[1];
  return nodes.find((node) =>
    number === undefined ? node.id === bare : node.number === Number(number),
  );
}

/** A note of canopy's own. */
export const canopyNote = (text: string): string => `${CANOPY}${text}`;

/** A change the node's lead made to it. */
export const leadNote = (args: {
  readonly kind: "moved by" | "update from";
  readonly title: string;
  readonly text: string;
}): string => `[${args.kind} "${args.title}"] ${args.text}`;

export const reportText = (from: NodeRef, text: string): string =>
  `[report from ${nodeName(from)}]\n\n${text}`;

/** A brief, and below it what the nodes it waited for or builds on reported. */
export const briefText = (
  brief: string,
  reports: readonly { readonly from: NodeRef; readonly text: string }[],
): string =>
  reports.length === 0
    ? brief
    : `${brief}\n\n${canopyNote("What the nodes you build on reported:")}\n\n${reports
        .map(({ from, text }) => `${nodeName(from)}:\n\n${text}`)
        .join("\n\n")}`;

export const questionText = (args: {
  readonly from: NodeRef;
  /** The node the question was meant for, which cannot answer. */
  readonly handedFrom: NodeRef | null;
  readonly question: string;
  readonly askId: string;
}): string => {
  const handed =
    args.handedFrom === null
      ? ""
      : ` It was meant for ${nodeName(args.handedFrom)}, which cannot answer now.`;
  return canopyNote(
    `${nodeName(args.from)} asks you, and waits for the answer.${handed}\n\n` +
      `${args.question}\n\nAnswer with \`reply\` and the ask id \`${args.askId}\`.`,
  );
};

export const answerToAskText = (args: {
  /** Null: the user. */
  readonly by: NodeRef | null;
  readonly question: string;
  readonly answer: string;
}): string => {
  const [firstLine] = args.question.split("\n", 1);
  const who = args.by === null ? "The user" : nodeName(args.by);
  return canopyNote(`${who} answered your question "${firstLine}":\n\n${args.answer}`);
};

/** Goes before a message the user typed while questions of the node are open to them. */
export const openQuestionsText = (
  questions: readonly { readonly id: string; readonly question: string }[],
): string => {
  const lines = questions.map(({ id, question }) => `- \`${id}\`: ${question.split("\n", 1)[0]}`);
  return canopyNote(
    "The user typed the message below. These questions of yours are still open to them:\n\n" +
      `${lines.join("\n")}\n\nWithdraw each one that the message settles or that no longer ` +
      "matters with `withdraw_question`. The others stay open.",
  );
};

/** The user's answers to the cards of one call. The web's question card reads this format back. */
export const cardAnswersText = (
  answers: readonly { readonly question: string; readonly answer: string }[],
): string =>
  canopyNote(
    `The user answered:\n\n${answers
      .map(({ question, answer }) => `**${question}**\n${answer}`)
      .join("\n\n")}`,
  );

export const pullText = (from: NodeRef, text: string): string =>
  canopyNote(
    `The user pulled the result of ${nodeName(from)} into this node. No files were moved.\n\n${text}`,
  );

export const markedDoneText = (node: NodeRef, summary: string): string =>
  canopyNote(`The user marked ${nodeName(node)} as done.\n\n${summary}`);

export const conflictText = (files: readonly string[]): string =>
  canopyNote(
    "Your work conflicts with the branch it lands on. That branch is merged into your worktree, " +
      `and these files have conflict markers:\n\n${files.map((file) => `- \`${file}\``).join("\n")}` +
      "\n\nResolve them and end your turn; canopy commits the merge and lands your work. You do " +
      "not need to report again.",
  );

/** Texts sent before nodes had numbers have none. */
const NAME = String.raw`(?:#\d+ )?"(.*?)" \((\S+?)\)`;
/** Texts with another node's words: its title, its id, then the words. */
const FROM_NODES = [
  { via: "roll_up", pattern: new RegExp(String.raw`^\[report from ${NAME}\]\n\n([\s\S]*)$`) },
  {
    via: "question",
    pattern: new RegExp(
      String.raw`^\[canopy\] ${NAME} asks you, and waits for the answer\.` +
        String.raw`(?: It was meant for .*, which cannot answer now\.)?\n\n([\s\S]*)` +
        "\\n\\nAnswer with `reply` and the ask id `[^`]+`\\.$",
    ),
  },
  {
    via: "answer",
    pattern: new RegExp(String.raw`^\[canopy\] ${NAME} answered your question ".*":\n\n([\s\S]*)$`),
  },
  {
    via: "pull",
    pattern: new RegExp(
      String.raw`^\[canopy\] The user pulled the result of ${NAME} into this node\. ` +
        String.raw`No files were moved\.\n\n([\s\S]*)$`,
    ),
  },
  {
    via: "roll_up",
    pattern: new RegExp(String.raw`^\[canopy\] The user marked ${NAME} as done\.\n\n([\s\S]*)$`),
  },
] as const;

/** The user's own words, after what canopy put before them. */
const USER_ANSWER = /^\[canopy\] The user answered(?: your question ".*")?:\n\n([\s\S]*)$/;
const CONFLICT = /^\[canopy\] Your work conflicts with the branch it lands on\. /;
const LEAD_NOTE = /^\[(moved by|update from) (".*?")\] ([\s\S]*)$/;

/** A note for the node, as the user reads it: "you" in it is the node. */
export function noteForUser(text: string): string {
  const lead = LEAD_NOTE.exec(text);
  if (lead !== null) {
    return `${lead[1] === "moved by" ? "Moved by" : "Update from"} ${lead[2]}: ${lead[3]}`;
  }
  return `Canopy told this node: ${text.replace(/^\[canopy\] /gm, "")}`;
}

/** What the transcript shows for a text canopy sent. A text in no known form, a brief, stays as is. */
export function readNodeText(text: string): UserBody {
  const comments = readReviewText(text);
  if (comments !== undefined) return { kind: "reviewBatch", comments };
  for (const { via, pattern } of FROM_NODES) {
    const [, title, fromThreadId, summary] = pattern.exec(text) ?? [];
    if (title !== undefined && fromThreadId !== undefined && summary !== undefined) {
      return { kind: "pulled", via, fromThreadId, title, summary };
    }
  }
  const answer = USER_ANSWER.exec(text)?.[1];
  if (answer !== undefined) return { kind: "user", text: answer };
  if (CONFLICT.test(text)) {
    return {
      kind: "notice",
      notice: "merge_conflict",
      text:
        "This node's work conflicts with the branch it lands on. Canopy asked it to resolve " +
        "these files:",
      files: [...text.matchAll(/^- `(.*)`$/gm)].flatMap(([, file]) => file ?? []),
    };
  }
  return text.startsWith(CANOPY) || LEAD_NOTE.test(text)
    ? { kind: "notice", notice: "custom", text: noteForUser(text) }
    : { kind: "user", text };
}
