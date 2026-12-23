/** What runs in a shell, read from the process table. */

export type Process = {
  readonly pid: number;
  readonly parent: number;
  /** The process group that has the terminal; it is named by its first process. */
  readonly foreground: number;
  readonly command: string;
};

export function parseProcesses(ps: string): ReadonlyMap<number, Process> {
  const processes = new Map<number, Process>();
  for (const line of ps.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(.*)$/.exec(line);
    if (match === null) continue;
    const [, pid, parent, foreground, command = ""] = match;
    processes.set(Number(pid), {
      pid: Number(pid),
      parent: Number(parent),
      foreground: Number(foreground),
      command: command.trim(),
    });
  }
  return processes;
}

export async function readProcesses(): Promise<ReadonlyMap<number, Process>> {
  const child = Bun.spawn(["ps", "-axo", "pid=,ppid=,tpgid=,command="], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  return parseProcesses(await new Response(child.stdout).text());
}

const INTERPRETERS = new Set(["node", "bun", "deno", "python", "python3", "ruby", "perl"]);
const COMMAND_MAX = 200;

/** `node /opt/homebrew/bin/pnpm.cjs dev` → `pnpm dev`, about what the owner typed. */
export function readableCommand(command: string): string {
  const words = command.split(/\s+/);
  const nameOf = (word: string | undefined) => word?.split("/").at(-1) ?? "";
  if (INTERPRETERS.has(nameOf(words[0])) && words[1]?.startsWith("/") === true) words.shift();
  const name = nameOf(words[0]).replace(/\.[cm]?js$/, "");
  return [name, ...words.slice(1)].join(" ").slice(0, COMMAND_MAX).trim() || "command";
}

const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "nu"]);

/**
 * Whether `pid` is a shell at its prompt with nothing started from it, a background job included.
 * False after `exec vim`, where the shell's process is no shell any more.
 */
export function isAtFreePrompt(processes: ReadonlyMap<number, Process>, pid: number): boolean {
  const shell = processes.get(pid);
  if (shell === undefined || shell.foreground !== pid) return false;
  // A login shell is called `-zsh`.
  const name = shell.command.split(/\s+/)[0]?.split("/").at(-1)?.replace(/^-/, "") ?? "";
  if (!SHELLS.has(name)) return false;
  return ![...processes.values()].some(({ parent }) => parent === pid);
}

/** The command that has the terminal of the shell `pid`; undefined at its prompt. */
export function foregroundCommand(
  processes: ReadonlyMap<number, Process>,
  pid: number,
): string | undefined {
  const shell = processes.get(pid);
  if (shell === undefined || shell.foreground <= 0 || shell.foreground === pid) return undefined;
  const leader = processes.get(shell.foreground);
  // A pipeline's first process may have ended while the others go on.
  return leader === undefined ? "command" : readableCommand(leader.command);
}
