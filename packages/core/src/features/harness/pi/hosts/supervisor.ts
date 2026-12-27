/**
 * Host processes as the OS sees them: start one detached in its own process group, tell whether
 * a recorded host is still the process it claims to be, and stop it without leaving tool
 * processes behind (option1-rewrite.md, "Processes" and "Stopping a host", spikes/sp12.md).
 */
import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { hostLaunch } from "@pi-canopy/host/protocol/host-launch";
import {
  HostRecord,
  hostRecordPath,
  hostSocketPath,
  hostsDir,
} from "@pi-canopy/host/protocol/host-record";
import type { HostClass } from "@pi-canopy/host/protocol/messages";

export interface SpawnHostOptions {
  hostId: string;
  hostClass: HostClass;
  dataDir: string;
  logsDir: string;
  /** A snapshot folder, `"bundled"`, or omitted to let the host resolve the user's release. */
  release?: string;
  /** The id of the host code it starts from (`hostCodeId`). */
  code: string;
  /** The host's environment before its own launch variables; the host sanitizes it. */
  env: NodeJS.ProcessEnv;
  readyTimeoutMs?: number;
}

export function hostLogPath(logsDir: string, hostId: string): string {
  return join(logsDir, `host-${hostId}.log`);
}

/**
 * Starts a host and resolves with its record once it is listening. The host outlives the server,
 * so it gets its own process group, its output goes to `<logsDir>/host-<id>.log`, and the server
 * keeps no handle that would hold its own event loop open.
 */
export async function spawnHost(options: SpawnHostOptions): Promise<HostRecord> {
  const launch = hostLaunch({
    hostId: options.hostId,
    hostClass: options.hostClass,
    dataDir: options.dataDir,
    code: options.code,
    ...(options.release ? { release: options.release } : {}),
  });
  mkdirSync(options.logsDir, { recursive: true });
  // The host's cwd: spawn fails with ENOENT when it is missing.
  mkdirSync(options.dataDir, { recursive: true });
  const logPath = hostLogPath(options.logsDir, options.hostId);
  const log = openSync(logPath, "a");
  const child = (() => {
    try {
      return spawn(launch.command, launch.args, {
        cwd: options.dataDir,
        detached: true,
        stdio: ["ignore", log, log],
        env: { ...options.env, ...launch.env },
      });
    } finally {
      closeSync(log);
    }
  })();
  child.unref();
  let exitCode: number | null | undefined;
  let spawnError: Error | undefined;
  child.once("exit", (code) => (exitCode = code));
  child.once("error", (error) => (spawnError = error));
  const pid = child.pid;
  if (pid === undefined) {
    await sleep(0);
    throw new Error(`host ${options.hostId} did not start: ${spawnError?.message ?? "no pid"}`);
  }

  const recordPath = hostRecordPath(options.dataDir, options.hostId);
  const deadline = Date.now() + (options.readyTimeoutMs ?? 30_000);
  for (;;) {
    const record = readHostRecord(recordPath);
    if (record?.pid === pid) return record;
    if (exitCode !== undefined) {
      throw new Error(
        `host ${options.hostId} exited with ${exitCode} before listening:\n${tail(logPath)}`,
      );
    }
    if (Date.now() > deadline) {
      forceKill(pid, pid);
      throw new Error(`host ${options.hostId} did not start within the timeout:\n${tail(logPath)}`);
    }
    await sleep(50);
  }
}

export function readHostRecord(path: string): HostRecord | undefined {
  try {
    const parsed = HostRecord.safeParse(JSON.parse(readFileSync(path, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Every record under `<dataDir>/hosts`, plus the ids of files that did not parse. */
export function readHostRecords(dataDir: string): { records: HostRecord[]; unreadable: string[] } {
  const dir = hostsDir(dataDir);
  if (!existsSync(dir)) return { records: [], unreadable: [] };
  const records: HostRecord[] = [];
  const unreadable: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const record = readHostRecord(join(dir, name));
    if (record) records.push(record);
    else unreadable.push(name.slice(0, -".json".length));
  }
  return { records, unreadable };
}

/**
 * True when `record.pid` is alive and is still that host: a pid the OS reused for another
 * process after the host died does not count.
 */
export function isHostAlive(record: Pick<HostRecord, "pid" | "hostId">): boolean {
  if (!isAlive(record.pid)) return false;
  try {
    const command = execFileSync("ps", ["-o", "command=", "-p", String(record.pid)], {
      encoding: "utf8",
    });
    return command.includes(`--id ${record.hostId}`);
  } catch {
    return false;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * Graceful: SIGTERM, and the host aborts its sessions, stops pi's detached bash children and
 * removes its files. Falls back to `forceKill` when the host is still alive after `timeoutMs`.
 */
export async function stopHost(
  record: HostRecord,
  dataDir: string,
  options: { graceful: boolean; timeoutMs?: number },
): Promise<"exited" | "killed" | "gone"> {
  if (!isHostAlive(record)) {
    removeHostFiles(dataDir, record.hostId);
    return "gone";
  }
  if (options.graceful) {
    signal(record.pid, "SIGTERM");
    if (await waitForExit(record.pid, options.timeoutMs ?? 15_000)) {
      removeHostFiles(dataDir, record.hostId);
      return "exited";
    }
  }
  forceKill(record.pid, record.pgid);
  await waitForExit(record.pid, 2_000);
  removeHostFiles(dataDir, record.hostId);
  return "killed";
}

/**
 * SP12 recipe: pi's bash tool starts each command in its own process group, so killing the
 * host's group leaves them running. Freeze the host group so it cannot start more, kill every
 * descendant's group, then kill the host group.
 */
export function forceKill(pid: number, pgid: number): void {
  signal(-pgid, "SIGSTOP");
  const groups = new Set(descendants(pid).map((proc) => proc.pgid));
  groups.delete(pgid);
  for (const group of groups) signal(-group, "SIGKILL");
  signal(-pgid, "SIGKILL");
}

export function removeHostFiles(dataDir: string, hostId: string): void {
  rmSync(hostRecordPath(dataDir, hostId), { force: true });
  rmSync(hostSocketPath(dataDir, hostId), { force: true });
}

interface Proc {
  pid: number;
  ppid: number;
  pgid: number;
}

function descendants(root: number): Proc[] {
  let out: string;
  try {
    out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid="], { encoding: "utf8" });
  } catch {
    return [];
  }
  const procs = out
    .split("\n")
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter(
      (cols): cols is [number, number, number] => cols.length === 3 && cols.every(Number.isInteger),
    )
    .map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }));
  const found: Proc[] = [];
  const queue = [root];
  for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
    for (const proc of procs) {
      if (proc.ppid !== parent) continue;
      found.push(proc);
      queue.push(proc.pid);
    }
  }
  return found;
}

function signal(target: number, name: NodeJS.Signals): void {
  try {
    process.kill(target, name);
  } catch {
    // Already gone.
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    if (Date.now() > deadline) return false;
    await sleep(50);
  }
  return true;
}

function tail(path: string, lines = 20): string {
  try {
    return readFileSync(path, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "(no log)";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
