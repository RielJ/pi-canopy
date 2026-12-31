/**
 * The texts canopy sends to nodes, and how the transcript shows each one. Writing and reading live
 * in this one file so they cannot drift apart.
 *
 * `readNodeText` only says what a text means. It does not prove who wrote it: a user can type
 * `[canopy]` too. Call it only for a message `sent-messages.ts` knows canopy sent.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { parseNodeRef } from "@pi-canopy/shared/places/node-label";
import type { CommandFailure } from "@/features/previews/run-command";
import type { UserBody } from "@/features/transcript/user-rows";
import type { ReportResult, ThreadRecord } from "../records/thread-records";
import { readReviewText } from "../review/review-text";

export type NodeRef = {
  readonly id: ThreadId;
  readonly title: string;
  /** Its ID in the tree. Absent: the node is gone. */
  readonly label?: string;
};

const CANOPY = "[canopy] ";

/** `3A "Title"`: how canopy names a node; every tool takes the ID back. Only the title without one. */
export const idAndTitle = ({
  label,
  title,
}: Pick<ThreadRecord, "title"> & Partial<Pick<ThreadRecord, "label">>): string =>
  `${label === undefined ? "" : `${label} `}"${title}"`;

/** `3A "Title" (thread id)`: for a text the transcript reads back. */
export const nodeName = (node: NodeRef): string => `${idAndTitle(node)} (${node.id})`;

/** The node a model wrote as `3A.4A`, `#3`, `3`, an id or `thread:<id>`; undefined otherwise. */
export function nodeByRef(nodes: readonly ThreadRecord[], ref: string): ThreadRecord | undefined {
  const bare = ref.trim().replace(/^thread:/, "");
  const parsed = parseNodeRef(bare);
  return nodes.find((node) => {
    if (node.id === bare) return true;
    if (parsed === null) return false;
    return parsed.kind === "label" ? node.label === parsed.label : node.number === parsed.number;
  });
}

export type NodeMatch =
  | { readonly kind: "found"; readonly node: ThreadRecord }
  /** Several have this title. */
  | { readonly kind: "many" }
  | { readonly kind: "none" };

/** As {@link nodeByRef}, then by exact title. */
export function findNode(nodes: readonly ThreadRecord[], ref: string): NodeMatch {
  const byRef = nodeByRef(nodes, ref);
  if (byRef !== undefined) return { kind: "found", node: byRef };
  const [first, second] = nodes.filter((node) => node.title === ref);
  if (first === undefined) return { kind: "none" };
  return second === undefined ? { kind: "found", node: first } : { kind: "many" };
}

/** A note of canopy's own. */
export const canopyNote = (text: string): string => `${CANOPY}${text}`;

/** A change the node's lead made to it. */
export const leadNote = (args: {
  readonly kind: "moved by" | "update from";
  readonly from: Pick<NodeRef, "title" | "label">;
  readonly text: string;
}): string => `[${args.kind} ${idAndTitle(args.from)}] ${args.text}`;

/** What a node reported. */
export type Report = { readonly text: string; readonly notChecked: readonly string[] };

const listed = (items: readonly string[]): string => items.map((item) => `- ${item}`).join("\n");

const reportBody = ({ text, notChecked }: Report): string =>
  notChecked.length === 0 ? text : `${text}\n\nNot checked:\n\n${listed(notChecked)}`;

/** What must be true at the end, as the node reads it. */
export const doneWhenText = (doneWhen: readonly string[]): string =>
  `This must be true before you report \`done\`:\n\n${listed(doneWhen)}`;

/** How the help below the report of a blocked node starts. Older texts go on differently. */
const BLOCKED_HELP_START = `\n\n${canopyNote("This node stays open, nothing of its work was merged")}`;

/** Below the report of a blocked node: what its parent can do. */
const BLOCKED_HELP =
  `${BLOCKED_HELP_START}, and what waits for it keeps waiting. ` +
  "You can answer its open question with `reply`, talk to it with `ask`, or give it a new brief " +
  "with `update_node`: each lets it work on. When a waiting node does not need it, use " +
  "`update_node` on that node: `startEarly` when it comes after this one, else `waitsFor` without " +
  "this one. To give up on it, use `remove_node`.";

/** A report as the parent gets it, with what the node's brief said must be true at the end. */
export function reportText(
  from: NodeRef,
  {
    result,
    doneWhen = [],
    ...report
  }: Report & { readonly result: ReportResult; readonly doneWhen?: readonly string[] },
): string {
  const asked =
    doneWhen.length === 0 ? "" : `\n\nIts brief asked for this at the end:\n\n${listed(doneWhen)}`;
  const body = `${reportBody(report)}${asked}`;
  return result === "blocked"
    ? `[blocked report from ${nodeName(from)}]\n\n${body}${BLOCKED_HELP}`
    : `[report from ${nodeName(from)}]\n\n${body}`;
}

/** What a node owes other nodes, as it reads it. */
export const owedText = (
  owed: readonly { readonly to: NodeRef; readonly need: string }[],
): string =>
  "Other nodes wait for this from you. Give each its thing with `hand_over` as soon as it is " +
  "ready; you cannot report `done` before that:\n\n" +
  listed(owed.map(({ to, need }) => `${nodeName(to)}: ${need}`));

/** What a node waited for and got, as it reads it. */
export const handedOverText = (
  things: readonly { readonly from: NodeRef; readonly need: string; readonly text: string }[],
): string =>
  [
    "Handed over to you:",
    ...things.map(({ from, need, text }) => `${nodeName(from)}, ${need}:\n\n${text}`),
  ].join("\n\n");

/**
 * A brief, below it what must be true at the end, what it owes other nodes, what it needs from
 * them, what it was handed, then what the nodes it waited for or comes after reported.
 */
export function briefText(
  { brief, doneWhen }: { readonly brief: string; readonly doneWhen: readonly string[] },
  {
    reports = [],
    needs = [],
    owed = [],
    handedOver = [],
  }: {
    readonly reports?: readonly (Report & { readonly from: NodeRef })[];
    readonly needs?: readonly { readonly from: NodeRef; readonly need: string }[];
    readonly owed?: Parameters<typeof owedText>[0];
    readonly handedOver?: Parameters<typeof handedOverText>[0];
  } = {},
): string {
  const parts = [brief];
  if (doneWhen.length > 0) parts.push(doneWhenText(doneWhen));
  if (owed.length > 0) parts.push(canopyNote(owedText(owed)));
  if (needs.length > 0) {
    parts.push(
      canopyNote(
        `You waited for this:\n\n${listed(needs.map(({ from, need }) => `${nodeName(from)}: ${need}`))}`,
      ),
    );
  }
  if (handedOver.length > 0) parts.push(canopyNote(handedOverText(handedOver)));
  if (reports.length > 0) {
    parts.push(
      canopyNote("What the nodes you build on reported:"),
      ...reports.map(({ from, ...report }) => `${nodeName(from)}:\n\n${reportBody(report)}`),
    );
  }
  return parts.join("\n\n");
}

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

/** What the project's checks said about a node's work, for the node itself. */
export const checksFailedText = (failures: readonly CommandFailure[]): string =>
  canopyNote(
    "The project's checks fail on your work, so it was not merged. The branch it lands on is " +
      `merged into your worktree, where they ran.\n\n${failures
        .map(({ command, how, output }) =>
          output === ""
            ? `\`${command}\` ${how} and printed nothing.`
            : `\`${command}\` ${how}. The end of its output:\n\n\`\`\`\n${output}\n\`\`\``,
        )
        .join("\n\n")}\n\nFix this and end your turn; canopy runs the checks again and lands ` +
      "your work. You do not need to report again.",
  );

/** `3A.4A `. Saved conversations also have `#3 `, and nothing from before nodes had numbers. */
export const MARK = String.raw`(?:(?:#\d+|HEAD|\d+[A-Z]+(?:\.\d+[A-Z]+)*) )?`;
const NAME = String.raw`${MARK}"(.*?)" \((\S+?)\)`;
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

/** The help below it is for the parent, not for the user. */
const BLOCKED_REPORT = new RegExp(String.raw`^\[blocked report from ${NAME}\]\n\n([\s\S]*)$`);

/** The user's own words, after what canopy put before them. */
const USER_ANSWER = /^\[canopy\] The user answered(?: your question ".*")?:\n\n([\s\S]*)$/;
const CONFLICT = /^\[canopy\] Your work conflicts with the branch it lands on\. /;
const LEAD_NOTE = new RegExp(String.raw`^\[(moved by|update from) (${MARK}".*?")\] ([\s\S]*)$`);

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
  const [, title, fromThreadId, blocked] = BLOCKED_REPORT.exec(text) ?? [];
  if (title !== undefined && fromThreadId !== undefined && blocked !== undefined) {
    const help = blocked.lastIndexOf(BLOCKED_HELP_START);
    const words = help === -1 ? blocked : blocked.slice(0, help);
    return {
      kind: "pulled",
      via: "roll_up",
      fromThreadId,
      title,
      summary: `**Blocked.**\n\n${words}`,
    };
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
