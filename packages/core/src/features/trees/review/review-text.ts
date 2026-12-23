/**
 * A sent batch of review comments as the node reads it (pi-kit RV-6), and the reader that turns it
 * back into the review card (RV-7). Both live here so they cannot drift apart.
 *
 * Everything a comment holds is indented below its numbered line, so no quoted code or text can
 * look like the next comment or like the end of the block.
 */
import {
  type SentReviewComment,
  SentReviewCommentSchema,
} from "@pi-canopy/shared/review/review-comment";
import { z } from "zod";

const OPEN = "<canopy-review>";
const CLOSE = "</canopy-review>";
const INDENT = "   ";
const QUOTE = `${INDENT}>`;

const BLOCK = new RegExp(`^${OPEN}\\n[^\\n]*\\n\\n([\\s\\S]*)\\n${CLOSE}$`);
/** Only a comment's first line starts at the margin. */
const NEXT_COMMENT = /\n\n(?=\d+\. )/;
const PLACE = /^\d+\. (.+):(\d+)(?:-(\d+))?(?: \((.*)\))?$/;
const OUTDATED = /changed in turn (\d+)/;

const linesOf = (text: string): string[] => text.replaceAll("\r\n", "\n").split("\n");
const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

function byPlace(a: SentReviewComment, b: SentReviewComment): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.side === b.side) return 0;
  return a.side === "old" ? -1 : 1;
}

function commentText(comment: SentReviewComment, at: number): string {
  const { path, side, line, endLine = line, quote, text, changedInTurn } = comment;
  const isRange = endLine !== line;
  const removed = isRange
    ? "removed lines, as they were before the change"
    : "removed line, as it was before the change";
  const notes = [
    ...(side === "old" ? [removed] : []),
    ...(changedInTurn === undefined ? [] : [`this line changed in turn ${changedInTurn}`]),
  ];
  return [
    `${at + 1}. ${path}:${line}${isRange ? `-${endLine}` : ""}` +
      (notes.length === 0 ? "" : ` (${notes.join("; ")})`),
    ...linesOf(quote).map((code) => (code === "" ? QUOTE : `${QUOTE} ${code}`)),
    "",
    ...linesOf(text.trim()).map((words) => (words === "" ? "" : `${INDENT}${words}`)),
  ].join("\n");
}

/** `mustReport`: the node's parent waits for its report, so it is told to give one again. */
export function reviewText(
  comments: readonly SentReviewComment[],
  { mustReport = false }: { readonly mustReport?: boolean } = {},
): string {
  const files = new Set(comments.map(({ path }) => path)).size;
  return [
    OPEN,
    `The user reviewed your changes: ${count(comments.length, "comment")} on ${count(files, "file")}.` +
      (mustReport ? " Call `report` again once you are done with them." : ""),
    "",
    comments.toSorted(byPlace).map(commentText).join("\n\n"),
    CLOSE,
  ].join("\n");
}

function readComment(written: string): unknown {
  const [first = "", ...rest] = written.split("\n");
  const [, path, line, endLine, notes = ""] = PLACE.exec(first) ?? [];
  const end = rest.findIndex((each) => !each.startsWith(QUOTE));
  const changedInTurn = OUTDATED.exec(notes)?.[1];
  return {
    path,
    side: notes.startsWith("removed line") ? "old" : "new",
    line: Number(line),
    ...(endLine === undefined ? {} : { endLine: Number(endLine) }),
    quote: rest
      .slice(0, end)
      .map((code) => code.slice(QUOTE.length + 1))
      .join("\n"),
    text: rest
      .slice(end + 1)
      .map((words) => words.slice(INDENT.length))
      .join("\n"),
    ...(changedInTurn === undefined ? {} : { changedInTurn: Number(changedInTurn) }),
  };
}

/** The comments of a sent batch. Undefined for any other text. */
export function readReviewText(text: string): SentReviewComment[] | undefined {
  const written = BLOCK.exec(text)?.[1];
  if (written === undefined) return undefined;
  const read = z
    .array(SentReviewCommentSchema)
    .min(1)
    .safeParse(written.split(NEXT_COMMENT).map(readComment));
  return read.success ? read.data : undefined;
}
