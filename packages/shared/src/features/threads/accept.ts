import { z } from "zod";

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
