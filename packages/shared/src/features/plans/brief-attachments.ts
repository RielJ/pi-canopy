import type { AttachedRef } from "./branch-fields";

/**
 * Brief attachments: files a planner hands a node by path. When a plan is written, the server
 * stores each file and adds one line per file to the end of the node's brief, under one heading.
 * The plan card reads that section back out of the brief. The refs themselves are `AttachedRef`
 * (`branch-fields.ts`).
 */

/**
 * The heading's tail is what the plan card keys on. Briefs written before attachments went by
 * reference say "copied verbatim from the repository" and still split.
 */
const HEADING =
  /\n## Attached files: (\d+), (?:stored for recall|copied verbatim from the repository)\n/;

function heading(count: number): string {
  return `## Attached files: ${count}, stored for recall`;
}

function rangeLabel(ref: Pick<AttachedRef, "from" | "to" | "lines">): string {
  if (ref.from === 1 && ref.to === ref.lines) return `all ${ref.lines} lines`;
  return `lines ${ref.from}-${ref.to} of ${ref.lines}`;
}

/**
 * `brief` followed by the attached-files section, one line per file; `brief` unchanged when nothing
 * is attached. The text lives in the blob store, so the section stays a few hundred bytes a file.
 */
export function withAttachedFiles(brief: string, refs: readonly AttachedRef[]): string {
  if (refs.length === 0) return brief;
  const lines = refs.map(
    (ref) =>
      `- \`${ref.path}\`, ${rangeLabel(ref)}` +
      `${ref.purpose === undefined ? "" : `: ${ref.purpose.replace(/\s+/g, " ")}`}. ` +
      `REQUIRED: recall({ "id": "${ref.sha}" }) before you start.`,
  );
  return [
    brief,
    "",
    heading(refs.length),
    "",
    "The planner attached these files. They may be untracked (such as .pi/), so they may not be " +
      "in your worktree: these stored copies are the ones to use. `recall` shows a copy exactly as " +
      "stored; for a long one pass offset and limit.",
    "",
    lines.join("\n"),
  ].join("\n");
}

/**
 * A brief split at its attached-files section, for the plan card: `text` before it, `attached`
 * the section without its heading, `count` the number of files. A brief with no section is all
 * `text`.
 */
export function splitAttachedFiles(brief: string): {
  readonly text: string;
  readonly attached?: { readonly count: number; readonly body: string };
} {
  const match = HEADING.exec(brief);
  if (match === null) return { text: brief };
  return {
    text: brief.slice(0, match.index),
    attached: {
      count: Number(match[1]),
      body: brief.slice(match.index + match[0].length).replace(/^\n/, ""),
    },
  };
}
