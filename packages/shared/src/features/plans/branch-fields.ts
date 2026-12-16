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
 * A Build node's acceptance bar (tree workflow K3). `accept` holds commands the gate runs in the
 * node's worktree (K4); `acceptManual` holds bars no command can check, judged by a reviewer.
 *
 * An `accept` entry is one command with arguments, because the check queue runs it with no shell.
 * Shared code cannot know the repository root, so every absolute or home path is refused, not only
 * the ones outside the repo; a command names repository paths relative to the worktree.
 */

/** Most `accept` commands per node. */
export const MAX_ACCEPT_COMMANDS = 5;
export const MAX_ACCEPT_MANUAL = 5;

/** Shell syntax a single command cannot contain. */
const SHELL_SYNTAX: readonly { readonly pattern: RegExp; readonly what: string }[] = [
  { pattern: /;/, what: "`;`" },
  { pattern: /&/, what: "`&` or `&&`" },
  { pattern: /\|/, what: "`|` or `||`" },
  { pattern: /\$\(/, what: "`$(`" },
  { pattern: /`/, what: "backticks" },
  { pattern: /[<>]/, what: "redirection" },
  { pattern: /[\r\n]/, what: "a line break" },
];

/** Why `command` is not one acceptable `accept` command, or null when it is. */
export function acceptCommandProblem(command: string): string | null {
  for (const { pattern, what } of SHELL_SYNTAX) {
    if (pattern.test(command)) return `has ${what}; write one command per entry`;
  }
  const words = command.trim().split(/\s+/);
  if (words[0] === "cd") return "starts with cd; commands run in the node's worktree";
  for (const word of words) {
    const bare = word.replace(/^['"]|['"]$/g, "").replace(/^--?[\w-]+=/, "");
    if (bare.startsWith("/") || bare.startsWith("~") || /^[a-zA-Z]:[\\/]/.test(bare))
      return `names the absolute path ${bare}; use a repository path`;
  }
  return null;
}

export const AcceptCommandSchema = z
  .string()
  .trim()
  .min(1)
  .max(400)
  .superRefine((command, ctx) => {
    const problem = acceptCommandProblem(command);
    if (problem !== null) ctx.addIssue({ code: "custom", message: `"${command}" ${problem}` });
  });

export const AcceptManualSchema = z.strictObject({
  bar: z.string().trim().min(1).max(400),
  /** Only you can judge it (visual sign-off, copy); otherwise a cheap reviewer judges it. */
  needsYou: z.boolean().optional(),
});
export type AcceptManual = z.infer<typeof AcceptManualSchema>;

export const AcceptListSchema = z.array(AcceptCommandSchema).min(1).max(MAX_ACCEPT_COMMANDS);
export const AcceptManualListSchema = z.array(AcceptManualSchema).min(1).max(MAX_ACCEPT_MANUAL);

/**
 * Names a thread or plan node picks (loop factory FR-I4). A leaf module: `thread-doc.ts` and
 * `plan.ts` both import it. Whether a name exists is checked server-side.
 */

/** A skill name as pi's frontmatter `name` (FR-S1). */
export const SkillNameSchema = z.string().trim().min(1).max(200);
export type SkillName = z.infer<typeof SkillNameSchema>;

/** An extension id as `ExtensionView.id` (FR-E1). */
export const ExtensionIdSchema = z.string().trim().min(1).max(500);
export type ExtensionId = z.infer<typeof ExtensionIdSchema>;

/**
 * Tree workflow K9: model sizes a feature tree picks from, configured in `config.json`
 * `roleModels`. Heads use `large`, Build nodes `mid` unless their plan node says otherwise,
 * reviewers `small`.
 */
export const MODEL_TIERS = ["large", "mid", "small"] as const;
export const ModelTierSchema = z.enum(MODEL_TIERS);
export type ModelTier = z.infer<typeof ModelTierSchema>;
