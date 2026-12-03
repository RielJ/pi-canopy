import { z } from "zod";

/**
 * Brief attachments: files a planner hands a node by path instead of pasting them into the brief.
 * `propose_threads` takes `attach` on a node; when the plan is written, the server copies each file
 * (or line range) from the project's repository into the end of the node's brief, under one
 * heading. The brief stays plain text, so the plan card, Edit plan and launch carry the copies
 * unchanged, and the node gets exactly what the user approved even if the file changes later.
 *
 * Why: a planner's output budget is what the context window leaves after its input. Pasting
 * prototype code into several briefs ran a whole-feature plan past it (thread 5772, #10820), and
 * untracked files such as `.pi/` are not in a build node's worktree.
 */

/** Most files attached to one node. */
export const MAX_ATTACHMENTS_PER_NODE = 12;

export const BriefAttachmentSchema = z
  .strictObject({
    path: z
      .string()
      .trim()
      .min(1)
      .describe(
        "A path relative to the repository root, or an absolute path inside the repository. " +
          "Untracked files such as .pi/ work.",
      ),
    from: z.number().int().min(1).optional().describe("First line, 1-based. Default: 1."),
    to: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe("Last line, inclusive. Default: the end of the file."),
  })
  .refine((a) => a.from === undefined || a.to === undefined || a.from <= a.to, {
    message: "from is after to",
    path: ["to"],
  });
export type BriefAttachment = z.infer<typeof BriefAttachmentSchema>;

/** One attached file as copied: its repository path, line range, and the lines themselves. */
export type AttachedExcerpt = {
  /** Repository-relative, with `/` separators. */
  readonly path: string;
  readonly from: number;
  readonly to: number;
  /** The file's line count, so a range reads "lines 30-165 of 912". */
  readonly lines: number;
  readonly text: string;
};

const HEADING = /\n## Attached files: (\d+), copied verbatim from the repository\n/;

function heading(count: number): string {
  return `## Attached files: ${count}, copied verbatim from the repository`;
}

/** A backtick fence longer than any backtick run in `text`, so the text cannot close it. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

function language(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1];
  return ext === undefined ? "" : ext.toLowerCase();
}

function rangeLabel(excerpt: AttachedExcerpt): string {
  if (excerpt.from === 1 && excerpt.to === excerpt.lines) return `all ${excerpt.lines} lines`;
  return `lines ${excerpt.from}-${excerpt.to} of ${excerpt.lines}`;
}

/** `brief` followed by the attached-files section; `brief` unchanged when nothing is attached. */
export function withAttachedFiles(brief: string, excerpts: readonly AttachedExcerpt[]): string {
  if (excerpts.length === 0) return brief;
  const files = excerpts.map((excerpt) => {
    const fence = fenceFor(excerpt.text);
    return [
      `### \`${excerpt.path}\`, ${rangeLabel(excerpt)}`,
      "",
      `${fence}${language(excerpt.path)}`,
      excerpt.text,
      fence,
    ].join("\n");
  });
  return [
    brief,
    "",
    heading(excerpts.length),
    "",
    "The planner attached these files. They may be untracked (such as .pi/), so they may not be " +
      "in your worktree: use these copies.",
    "",
    files.join("\n\n"),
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
