import type { TreeChangesNode } from "@pi-canopy/shared/changes/changes";
import type {
  DraftReviewComment,
  ReviewSide,
  SentReviewComment,
} from "@pi-canopy/shared/review/review-comment";
import { splitPath, type NumberedLine } from "../changes-model";

/** The lines a comment is on, and the code they held when they were picked. */
export type PickedLines = Pick<
  SentReviewComment,
  "path" | "side" | "line" | "endLine" | "quote" | "changedInTurn"
>;

/** The line's number on that side; undefined when it does not exist there. */
export function numberOn(line: NumberedLine, side: ReviewSide): number | undefined {
  if (side === "old") return line.kind === "add" ? undefined : line.oldLine;
  return line.kind === "remove" ? undefined : line.newLine;
}

/** Pure: lines `from` to `to` of one side of a hunk; undefined when the hunk has none of them. */
export function pickLines({
  path,
  lines,
  side,
  from,
  to,
}: {
  path: string;
  lines: readonly NumberedLine[];
  side: ReviewSide;
  from: number;
  to: number;
}): PickedLines | undefined {
  const first = Math.min(from, to);
  const last = Math.max(from, to);
  const picked = lines.filter((line) => {
    const number = numberOn(line, side);
    return number !== undefined && number >= first && number <= last;
  });
  if (picked.length !== last - first + 1) return undefined;
  const changedInTurn = Math.max(0, ...picked.map((line) => line.changedInTurn ?? 0));
  return {
    path,
    side,
    line: first,
    ...(last === first ? {} : { endLine: last }),
    quote: picked.map(({ text }) => text).join("\n"),
    ...(changedInTurn === 0 ? {} : { changedInTurn }),
  };
}

/**
 * Pure: whether the hunk shows these lines as they were picked. A comment is never moved to another
 * line, so once its line holds other code it only shows in the list of comments (RV-4b).
 */
export function hasLines(lines: readonly NumberedLine[], at: PickedLines): boolean {
  const here = pickLines({ ...at, lines, from: at.line, to: at.endLine ?? at.line });
  return here?.quote === at.quote && here.changedInTurn === at.changedInTurn;
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** `3 comments on 2 files`. */
export function commentCount(comments: readonly Pick<SentReviewComment, "path">[]): string {
  const files = new Set(comments.map(({ path }) => path)).size;
  return `${plural(comments.length, "comment")} on ${plural(files, "file")}`;
}

/** `session.ts:34-40`. */
export function placeName({ path, line, endLine }: PickedLines): string {
  return `${splitPath(path).name}:${line}${endLine === undefined ? "" : `-${endLine}`}`;
}

/** Pure: in the order they are sent. */
export function byPlace(a: PickedLines, b: PickedLines): number {
  if (a.path !== b.path) return a.path < b.path ? -1 : 1;
  return a.line - b.line;
}

/** Pure: the comments of each node they go to, in the order the nodes were first commented on. */
export function byTarget(
  comments: readonly DraftReviewComment[],
): [target: string, comments: DraftReviewComment[]][] {
  const groups = new Map<string, DraftReviewComment[]>();
  for (const comment of comments) {
    const group = groups.get(comment.targetThreadId);
    if (group === undefined) groups.set(comment.targetThreadId, [comment]);
    else group.push(comment);
  }
  return [...groups];
}

/** Code that says something on its own; a brace or a blank line is in every file. */
const TELLING = /\w{3}/;

/** Pure: whether `node` is below `aboveId`, which is the viewed HEAD or a sub-head. */
function isBelow(
  node: TreeChangesNode,
  {
    aboveId,
    headId,
    nodes,
  }: { aboveId: string; headId: string; nodes: readonly TreeChangesNode[] },
): boolean {
  if (node.threadId === aboveId) return false;
  if (aboveId === headId || node.subHeadId === aboveId) return true;
  const subHead = nodes.find(({ threadId }) => threadId === node.subHeadId);
  return subHead !== undefined && isBelow(subHead, { aboveId, headId, nodes });
}

/**
 * Pure: the node a comment on `nodeId`'s file goes to: the last one to change the line (RV-8).
 * Each node's diff comes from its own snapshots, so another node changed a line later when it
 * removed what this one added, and changed it first when it added what this one only shows. A node
 * below that lands during a turn is in that turn's snapshots too, so a line both added is its line.
 */
export function targetOf({
  at,
  nodeId,
  headId,
  nodes,
  lines,
}: {
  at: PickedLines;
  nodeId: string;
  /** The node whose Changes are on screen. */
  headId: string;
  nodes: readonly TreeChangesNode[];
  /** Of the hunk the lines were picked in. */
  lines: readonly NumberedLine[];
}): string {
  if (at.side === "old") return nodeId;
  const texts = lines.flatMap((line) => {
    const number = numberOn(line, "new");
    const isPicked = number !== undefined && number >= at.line && number <= (at.endLine ?? at.line);
    return isPicked && TELLING.test(line.text) ? [{ kind: line.kind, text: line.text }] : [];
  });
  const other = nodes.findLast((node) => {
    if (node.threadId === nodeId) return false;
    const landsHere = isBelow(node, { aboveId: nodeId, headId, nodes });
    return node.files.some(
      (file) =>
        file.path === at.path &&
        file.hunks.some((hunk) =>
          hunk.lines.some((line) =>
            texts.some(
              ({ kind, text }) =>
                line.text === text &&
                (line.kind === (kind === "add" ? "remove" : "add") ||
                  (landsHere && line.kind === "add")),
            ),
          ),
        ),
    );
  });
  return other?.threadId ?? nodeId;
}
