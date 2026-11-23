/**
 * Which tools run commands, and how to read the command line from a call's arguments. The filters
 * match by command prefix ("git log"), so a call must give one string.
 */
import { basename } from "node:path";
import { z } from "zod";

/** How a tool carries its command: a shell string (`bash`) or an argv array (`run`). */
export type CommandShape = "command" | "argv";

/** Tool name to the shape of its command argument. */
export type CommandTools = Readonly<Record<string, CommandShape>>;

/** M1 `run({ argv })` and build-mode `bash({ command })`. */
export const DEFAULT_COMMAND_TOOLS = {
  bash: "command",
  run: "argv",
} as const satisfies CommandTools;

const CommandArgs = z.object({ command: z.string().min(1) });
const ArgvArgs = z.object({ argv: z.array(z.string()).min(1) });

const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);

/**
 * A filterable command line from argv: `sh -c "<script>"` gives the script; otherwise the
 * program's basename (so `/usr/bin/git` matches "git") followed by its arguments.
 */
function argvCommand(argv: readonly [string, ...string[]]): string {
  const [program, ...rest] = argv;
  const name = basename(program);
  const [flag, script] = rest;
  if (SHELLS.has(name) && flag === "-c" && script !== undefined) return script;
  return [name, ...rest].join(" ");
}

/** The command line of a call to `toolName`, or undefined when the tool runs no command or the arguments do not parse. */
export function commandOf(input: {
  readonly tools: CommandTools;
  readonly toolName: string;
  readonly args: unknown;
}): string | undefined {
  const shape = input.tools[input.toolName];
  if (shape === undefined) return undefined;
  switch (shape) {
    case "command": {
      const parsed = CommandArgs.safeParse(input.args);
      return parsed.success ? parsed.data.command : undefined;
    }
    case "argv": {
      const parsed = ArgvArgs.safeParse(input.args);
      if (!parsed.success) return undefined;
      const [program, ...rest] = parsed.data.argv;
      return program === undefined ? undefined : argvCommand([program, ...rest]);
    }
    default: {
      const _exhaustive: never = shape;
      return _exhaustive;
    }
  }
}
