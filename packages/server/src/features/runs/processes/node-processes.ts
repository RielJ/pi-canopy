/**
 * Processes a node leaves running. A node's bash (and a discuss node's `run`) can start a dev
 * server or a watcher in the background; it outlives the command, and nothing else stops it. Every
 * shell the server starts for a node carries `PI_CANOPY_NODE=<serverKey>:<threadId>` in its
 * environment, which its children inherit through `cd`, `&`, `nohup` and pnpm scripts. This module
 * finds the processes that carry this server's tag and stops them.
 *
 * - `serverKey` hashes the data dir, so a dev or test server never stops a release server's
 *   processes (README, "Dev and test servers").
 * - The tag is read from the environment only. `ps -E` prints the arguments and the environment on
 *   one line, so the arguments (read by a second `ps` without `-E`) are cut off first: a `grep` for
 *   the tag is not a tagged process.
 * - Linux reads `/proc/<pid>/environ`. Other platforms list nothing.
 * - Gap: macOS hides the environment of some of its own binaries from `ps -E` (seen with
 *   `/bin/sleep`), so those are not found. A node process (Vite, Next, pnpm) is.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

export const NODE_PROCESS_ENV = "PI_CANOPY_NODE";

/** A process this server tagged for a node. */
export type TaggedProcess = { readonly pid: number; readonly threadId: string };

/** Short, stable id of one server's data dir. */
export function serverKeyOf(dataDir: string): string {
  return createHash("sha256").update(dataDir).digest("hex").slice(0, 12);
}

/** The environment entry every shell started for `threadId` carries. */
export function nodeProcessEnv(serverKey: string, threadId: string): Record<string, string> {
  return { [NODE_PROCESS_ENV]: `${serverKey}:${threadId}` };
}

/** Pure: the thread a process's environment tags it with for `serverKey`, if any. */
export function taggedThread(env: string, serverKey: string): string | undefined {
  const prefix = `${NODE_PROCESS_ENV}=${serverKey}:`;
  // Linux separates entries with NUL, `ps -E` with spaces.
  const token = env
    .replaceAll("\0", " ")
    .split(/\s/)
    .find((part) => part.startsWith(prefix));
  const threadId = token?.slice(prefix.length);
  return threadId === "" ? undefined : threadId;
}

/** `pid` and the rest of one `ps -o pid=,command=` line. */
function psLines(output: string): Map<number, string> {
  const lines = new Map<number, string>();
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+) (.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) lines.set(Number(match[1]), match[2]);
  }
  return lines;
}

/**
 * Pure: the tagged processes in two `ps` listings, one without the environment (`args`) and one
 * with it (`withEnv`). A pid missing from either listing, or whose line changed between the two
 * calls, is skipped.
 */
export function parsePs(args: string, withEnv: string, serverKey: string): TaggedProcess[] {
  const commands = psLines(args);
  const found: TaggedProcess[] = [];
  for (const [pid, line] of psLines(withEnv)) {
    const command = commands.get(pid);
    if (command === undefined || !line.startsWith(command)) continue;
    const threadId = taggedThread(line.slice(command.length), serverKey);
    if (threadId !== undefined) found.push({ pid, threadId });
  }
  return found;
}

async function listDarwin(serverKey: string): Promise<TaggedProcess[]> {
  const options = { maxBuffer: 64 * 1024 * 1024 };
  const args = await run("ps", ["-axww", "-o", "pid=", "-o", "command="], options);
  const withEnv = await run("ps", ["-axww", "-E", "-o", "pid=", "-o", "command="], options);
  return parsePs(args.stdout, withEnv.stdout, serverKey);
}

async function listLinux(serverKey: string): Promise<TaggedProcess[]> {
  const found: TaggedProcess[] = [];
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const threadId = taggedThread(await readFile(`/proc/${name}/environ`, "utf8"), serverKey);
      if (threadId !== undefined) found.push({ pid: Number(name), threadId });
    } catch {
      // Gone, or another user's process.
    }
  }
  return found;
}

/** Every live process tagged by this server, never the server itself. */
export async function listTaggedProcesses(serverKey: string): Promise<TaggedProcess[]> {
  let found: TaggedProcess[] = [];
  if (process.platform === "darwin") found = await listDarwin(serverKey);
  if (process.platform === "linux") found = await listLinux(serverKey);
  return found.filter(({ pid }) => pid !== process.pid && pid > 1);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // Already gone.
  }
}

/**
 * SIGTERM each pid, then SIGKILL whatever still runs after `graceMs`. Resolves with how many were
 * running when it started.
 */
export async function stopProcesses(pids: readonly number[], graceMs = 3000): Promise<number> {
  const running = pids.filter(alive);
  for (const pid of running) signal(pid, "SIGTERM");
  const deadline = Date.now() + graceMs;
  while (running.some(alive) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  for (const pid of running.filter(alive)) signal(pid, "SIGKILL");
  return running.length;
}
