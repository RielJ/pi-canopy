/**
 * One preview command as an OS process (`.pi/plans/preview-spec.md`): `sh -c <command>` in its own
 * process group, an HTTP probe for "ready", and a stop that reaches every process the command
 * started (pnpm, vite, esbuild).
 */
import { spawn } from "node:child_process";
import { request } from "node:http";
import { basename, delimiter } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";

/** How a preview command ended. `error`: it never started (a missing folder, say). */
export type ProcessExit = {
  readonly code: number | null;
  readonly signal: string | null;
  readonly error?: string;
};

export type PreviewProcess = {
  /** The shell's pid, which is also the process group id. Undefined when spawn failed. */
  readonly pid: number | undefined;
  /** Resolves once the shell exits, or failed to start. Never rejects. */
  readonly exited: Promise<ProcessExit>;
  /**
   * SIGTERM to the whole group, SIGKILL to what is left after `graceMs`; resolves once the group is
   * gone. Works after the shell exited too: a server it left behind is still in the group. A second
   * call returns the first one's promise, because the group id can be reused once the group is gone.
   */
  stop(graceMs?: number): Promise<void>;
};

export const STOP_GRACE_MS = 5000;
const KILL_WAIT_MS = 2000;
const POLL_MS = 50;
const MAX_LOG_LINES = 500;
const MAX_LINE_LENGTH = 2000;

/** The last 500 lines of output, oldest first, as plain text: ANSI codes are removed. */
export class LogLines {
  #lines: string[] = [];

  push(line: string): void {
    const clean = stripVTControlCharacters(line);
    this.#lines.push(
      clean.length > MAX_LINE_LENGTH ? `${clean.slice(0, MAX_LINE_LENGTH)}…` : clean,
    );
    if (this.#lines.length > MAX_LOG_LINES) this.#lines.shift();
  }

  lines(): string[] {
    return [...this.#lines];
  }
}

/** True while any process of group `pgid` is alive. */
export function groupAlive(pgid: number): boolean {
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
    // The group ended on its own.
  }
}

async function goneWithin(pgid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (groupAlive(pgid)) {
    if (Date.now() >= deadline) return false;
    await sleep(POLL_MS);
  }
  return true;
}

/** Stops process group `pgid`: SIGTERM, then SIGKILL after `graceMs` if any process is left. */
export async function stopGroup(pgid: number, graceMs = STOP_GRACE_MS): Promise<void> {
  signalGroup(pgid, "SIGTERM");
  if (await goneWithin(pgid, graceMs)) return;
  signalGroup(pgid, "SIGKILL");
  await goneWithin(pgid, KILL_WAIT_MS);
}

/** The scrubbed environment, without the `node` that is really Bun which `bun --bun` puts on PATH. */
export function previewEnv(extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env = scrubbedEnv();
  const path = (env["PATH"] ?? "")
    .split(delimiter)
    .filter((dir) => !basename(dir).startsWith("bun-node-"))
    .join(delimiter);
  return { ...env, PATH: path, ...extra };
}

export function spawnPreview({
  command,
  cwd,
  env,
  onLine,
}: {
  command: string;
  cwd: string;
  env: Readonly<Record<string, string>>;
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
  const exited = new Promise<ProcessExit>((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error: error.message }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const { pid } = child;
  let stopped: Promise<void> | undefined;
  return {
    pid,
    exited,
    stop(graceMs) {
      stopped ??= pid === undefined ? Promise.resolve() : stopGroup(pid, graceMs);
      return stopped;
    },
  };
}

/** Where a command's server answers. A dev server may listen on either loopback (Vite on `::1`). */
export type AppAddress = { readonly host: "127.0.0.1" | "::1"; readonly port: number };

/** True when anything answers HTTP at `address`, whatever the status. */
function answers({ host, port }: AppAddress): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request({
      host,
      port,
      path: "/",
      headers: { host: `localhost:${port}` },
      timeout: 2000,
      agent: false,
    });
    req.once("response", (res) => {
      resolve(true);
      res.destroy();
    });
    req.once("timeout", () => {
      resolve(false);
      req.destroy();
    });
    req.on("error", () => resolve(false));
    req.end();
  });
}

export type ReadyResult =
  | { readonly kind: "ready"; readonly address: AppAddress }
  | { readonly kind: "timeout" }
  /** The process exited or the wait was aborted; whoever did that owns what comes next. */
  | { readonly kind: "ended" };

/** Polls `port` on both loopbacks until one answers, the process exits, or time runs out. */
export async function waitForHttp({
  port,
  timeoutMs,
  exited,
  signal,
}: {
  port: number;
  timeoutMs: number;
  exited: Promise<unknown>;
  signal: AbortSignal;
}): Promise<ReadyResult> {
  const ended = new AbortController();
  void exited.then(() => ended.abort());
  const either = AbortSignal.any([ended.signal, signal]);
  const addresses: readonly AppAddress[] = [
    { host: "127.0.0.1", port },
    { host: "::1", port },
  ];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (either.aborted) return { kind: "ended" };
    const found = await Promise.all(addresses.map(answers));
    if (either.aborted) return { kind: "ended" };
    const address = addresses.find((_, index) => found[index] === true);
    if (address !== undefined) return { kind: "ready", address };
    await sleep(200, undefined, { signal: either }).catch(() => undefined);
  }
  return { kind: "timeout" };
}
