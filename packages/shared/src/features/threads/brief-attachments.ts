import { z } from "zod";

/**
 * Brief attachments: files a planner hands a node by path instead of pasting them into the brief.
 * `propose_threads` takes `attach` on a node; when the plan is written, the server copies each file
 * (or line range) from the project's repository into the blob store (`<dataDir>/blobs/<sha256>`,
 * content-addressed, never deleted) and adds one line per file to the end of the node's brief,
 * under one heading: path, range, purpose, and the sha256 the node opens with `recall`. The brief
 * stays small and plain text, so the plan card, Edit plan and launch carry it unchanged, and the
 * node gets exactly what the user approved even if the file changes later. The text is not pasted
 * into the brief: every later request would carry it, and every fork would copy it.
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
    purpose: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .optional()
      .describe("Why the node needs this file, in one line. It is shown next to the path."),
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

/**
 * An attached file once stored: the excerpt's place in the repository and where its text is. Also
 * kept as data on the plan branch and the launched thread (`attached`), so the blob store's sweep
 * finds the blobs a thread references without reading briefs.
 */
export const AttachedRefSchema = z.strictObject({
  /** Repository-relative, with `/` separators. */
  path: z.string().min(1),
  from: z.number().int().min(1),
  to: z.number().int().min(1),
  /** The file's line count. */
  lines: z.number().int().min(1),
  /** The blob the text is stored under (SHA-256 hex), opened with `recall({ id })`. */
  sha: z.string().regex(/^[0-9a-f]{64}$/),
  purpose: z.string().optional(),
});
export type AttachedRef = z.infer<typeof AttachedRefSchema>;

/** `attached` on a plan branch or a thread: its refs, in brief order. Absent reads as `[]`. */
export const AttachedRefListSchema = z.array(AttachedRefSchema);

/**
 * The heading's tail is what the plan card keys on. Briefs written before attachments went by
 * reference say "copied verbatim from the repository" and still split.
 */
const HEADING =
  /\n## Attached files: (\d+), (?:stored for recall|copied verbatim from the repository)\n/;

function heading(count: number): string {
  return `## Attached files: ${count}, stored for recall`;
}

function rangeLabel(ref: Omit<AttachedExcerpt, "text">): string {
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
