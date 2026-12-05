/**
 * One preview command as an OS process (`.pi/plans/preview-spec.md`): `sh -c <command>` in its own
 * process group, its output kept as the last lines, an HTTP probe for "ready", and a stop that
 * reaches every process the command started (pnpm → vite → esbuild).
 */
import { spawn } from "node:child_process";
import { request } from "node:http";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

/** How a preview command ended. `error`: it never started (a missing folder, say). */
export type PreviewExit = {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly error?: string;
};

export type PreviewProcess = {
  /** The shell's pid, which is also the process group id. Undefined when spawn failed. */
  readonly pid: number | undefined;
  /** Resolves once the shell exits, or failed to start. Never rejects. */
  readonly exited: Promise<PreviewExit>;
  /**
   * SIGTERM to the whole group; SIGKILL to what is left after `graceMs`. Resolves once the group
   * is gone (or after the SIGKILL). Safe to call more than once and after the shell exited: a
   * server the shell left behind is still in the group.
   */
  stop(graceMs?: number): Promise<void>;
};

/** Most characters kept of one output line. */
const MAX_LINE = 2000;

/** The last `max` lines, oldest first. */
export class LogLines {
  readonly #max: number;
  #lines: string[] = [];

  constructor(max = 500) {
    this.#max = max;
  }

  push(line: string): void {
    const clean = stripVTControlCharacters(line);
    this.#lines.push(clean.length > MAX_LINE ? `${clean.slice(0, MAX_LINE)}…` : clean);
    if (this.#lines.length > this.#max) this.#lines.splice(0, this.#lines.length - this.#max);
  }

  lines(): string[] {
    return [...this.#lines];
  }
}

/** True while any process of group `pgid` is alive. */
function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch {
    // ESRCH: the group is gone already.
  }
}

/** Stops process group `pgid`: SIGTERM, then SIGKILL after `graceMs` if any process is left. */
export async function stopGroup(pgid: number, graceMs = 5000): Promise<void> {
  if (!groupAlive(pgid)) return;
  signalGroup(pgid, "SIGTERM");
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    await sleep(100);
    if (!groupAlive(pgid)) return;
  }
  signalGroup(pgid, "SIGKILL");
}

export function spawnPreview({
  command,
  cwd,
  env,
  onLine,
}: {
  command: string;
  cwd: string;
  env: Record<string, string>;
  onLine: (line: string) => void;
}): PreviewProcess {
  const child = spawn("/bin/sh", ["-c", command], {
    cwd,
    env,
    // Its own process group, so a stop reaches the whole tree.
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream, crlfDelay: Infinity }).on("line", onLine);
  }
  const exited = new Promise<PreviewExit>((resolve) => {
    child.once("error", (err) => resolve({ code: null, signal: null, error: err.message }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const pid = child.pid;
  return {
    pid,
    exited,
    async stop(graceMs) {
      if (pid !== undefined) await stopGroup(pid, graceMs);
    },
  };
}

/** True when anything answers HTTP on `localhost:port`, whatever the status. */
function answers(port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    // `localhost`: Node tries IPv6 and IPv4, and a dev server may listen on either (Vite on ::1).
    const req = request({ host: "localhost", port, method: "GET", path: "/", timeout: timeoutMs });
    req.once("response", (res) => {
      res.resume();
      resolve(true);
    });
    req.once("timeout", () => req.destroy());
    req.once("error", () => resolve(false));
    req.end();
  });
}

/** Polls `localhost:port` until it answers, the process exits, `signal` aborts, or time runs out. */
export async function waitForHttp({
  port,
  timeoutMs,
  exited,
  signal,
  intervalMs = 250,
}: {
  port: number;
  timeoutMs: number;
  exited: Promise<unknown>;
  signal: AbortSignal;
  intervalMs?: number;
}): Promise<"ready" | "timeout" | "exited" | "aborted"> {
  let gone = false;
  void exited.then(() => {
    gone = true;
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal.aborted) return "aborted";
    if (gone) return "exited";
    if (await answers(port, Math.min(2000, timeoutMs))) return "ready";
    try {
      await sleep(intervalMs, undefined, { signal });
    } catch {
      return "aborted";
    }
  }
  return "timeout";
}
