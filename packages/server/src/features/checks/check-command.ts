/**
 * Parse one check command (a plan's `accept` entry or a `run_check` call) into an argv. A check is
 * a single program with arguments: no shell, so no operators, substitutions or `cd`. The queue runs
 * the argv with no shell, so this parse is what makes `pnpm test -- a.test.ts` mean what it says.
 */
import { parse } from "shell-quote";

export type ParsedCheckCommand =
  | { readonly ok: true; readonly argv: readonly [string, ...string[]] }
  | { readonly ok: false; readonly reason: string };

/** Parse `command` into an argv, or say why it is not a single command. */
export function parseCheckCommand(command: string): ParsedCheckCommand {
  if (command.includes("\0")) return { ok: false, reason: "The command contains a NUL byte" };
  if (/\$\(|`/.test(command))
    return { ok: false, reason: "Command substitution is not allowed in a check" };
  const words: string[] = [];
  // shell-quote reads `$NAME` from the env callback; returning it unchanged keeps the text literal.
  for (const entry of parse(command, (name) => `$${name}`)) {
    if (typeof entry !== "string")
      return { ok: false, reason: "A check is one command: no operators, globs or comments" };
    words.push(entry);
  }
  const [program, ...args] = words;
  if (program === undefined) return { ok: false, reason: "The command is empty" };
  if (program === "cd") return { ok: false, reason: "A check runs in the worktree; drop the `cd`" };
  return { ok: true, argv: [program, ...args] };
}
