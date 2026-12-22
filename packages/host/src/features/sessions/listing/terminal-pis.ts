/**
 * Finds the session files a `pi` running in a terminal is writing (option1-rewrite.md R2). pi takes
 * no lock on its session file and appends with `appendFileSync`, so nothing on the file says it is
 * in use. Instead: list the processes named `pi` (the CLI sets that title), read each one's cwd and
 * start time, and treat the session files in that cwd that changed after the process started as
 * its own.
 *
 * The match over-approximates: two `pi`s in one folder claim the two newest files changed since the
 * older one started. A false claim only makes a tab read-only (it can still fork), while a missed
 * one lets two writers branch the same file, so erring this way is the safe side.
 */
import { execFile } from "node:child_process";
import { readlink } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface TerminalPi {
  pid: number;
  cwd: string;
  /** Epoch ms, to the second. */
  startedAt: number;
}

/** A session file as the listing sees it. */
export interface ClaimableFile {
  file: string;
  cwd: string;
  /** Epoch ms. */
  modifiedAt: number;
}

/** `ps` etime: `[[dd-]hh:]mm:ss` → seconds; undefined when malformed. */
export function parseElapsed(text: string): number | undefined {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (match === null) return undefined;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

/**
 * The files each `pi` claims: per cwd, the newest files changed since the earliest of its `pi`s
 * started, one per `pi`, newest `pi` first. A file in no `pi`'s cwd is never claimed.
 */
export function claimFiles(
  pis: readonly TerminalPi[],
  files: readonly ClaimableFile[],
): Map<string, number> {
  const claims = new Map<string, number>();
  const byCwd = new Map<string, TerminalPi[]>();
  for (const pi of pis) byCwd.set(pi.cwd, [...(byCwd.get(pi.cwd) ?? []), pi]);
  for (const [cwd, group] of byCwd) {
    const since = Math.min(...group.map((pi) => pi.startedAt));
    const owners = group.toSorted((a, b) => b.startedAt - a.startedAt);
    const recent = files
      .filter((file) => file.cwd === cwd && file.modifiedAt >= since)
      .toSorted((a, b) => b.modifiedAt - a.modifiedAt)
      .slice(0, owners.length);
    recent.forEach((file, index) => {
      const owner = owners[index];
      if (owner !== undefined) claims.set(file.file, owner.pid);
    });
  }
  return claims;
}

async function output(command: string, args: string[]): Promise<string> {
  try {
    return (await run(command, args, { timeout: 5_000 })).stdout;
  } catch (error) {
    // pgrep exits 1 when nothing matches; lsof exits 1 when one pid vanished but prints the rest.
    if (error instanceof Error && "stdout" in error && typeof error.stdout === "string") {
      return error.stdout;
    }
    throw error;
  }
}

async function cwdsByPid(pids: readonly number[]): Promise<Map<number, string>> {
  const cwds = new Map<number, string>();
  if (process.platform === "linux") {
    await Promise.all(
      pids.map(async (pid) => {
        const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => undefined);
        if (cwd !== undefined) cwds.set(pid, cwd);
      }),
    );
    return cwds;
  }
  // `-Fpn` prints `p<pid>` then `n<path>` lines per process.
  const text = await output("lsof", ["-a", "-p", pids.join(","), "-d", "cwd", "-Fpn"]);
  let pid: number | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== undefined) cwds.set(pid, line.slice(1));
  }
  return cwds;
}

/** The `pi` processes running now, other than this one; empty where `pgrep` or `ps` is missing. */
export async function findTerminalPis(now = Date.now()): Promise<TerminalPi[]> {
  try {
    const pids = (await output("pgrep", ["-x", "pi"]))
      .split("\n")
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
    if (pids.length === 0) return [];
    const elapsed = new Map<number, number>();
    for (const line of (await output("ps", ["-o", "pid=,etime=", "-p", pids.join(",")])).split(
      "\n",
    )) {
      const [pid, etime] = line.trim().split(/\s+/);
      const seconds = parseElapsed(etime ?? "");
      if (pid !== undefined && seconds !== undefined) elapsed.set(Number(pid), seconds);
    }
    const cwds = await cwdsByPid(pids);
    return pids.flatMap((pid) => {
      const cwd = cwds.get(pid);
      const seconds = elapsed.get(pid);
      if (cwd === undefined || seconds === undefined) return [];
      // `ps` rounds down to the second: start a second early so a file written in the
      // process's first second still counts.
      return [{ pid, cwd, startedAt: now - (seconds + 1) * 1000 }];
    });
  } catch {
    return [];
  }
}
