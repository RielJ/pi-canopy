/**
 * The write lock on a session file: one canopy host writes it at a time. It is a `proper-lockfile`
 * lock directory (`<file>.lock`), which alone counts as held until 10 s after its owner died. So
 * `<file>.lock.owner` names the owner, and a dead owner's lock is taken over at once.
 *
 * - Every acquire runs under a second, short lock (`<file>.take.lock`). Without it, two hosts that
 *   both see a dead owner could each remove the lock, the second one removing the first's new lock.
 * - The record names the lock directory it was written for. A host from before this file writes no
 *   record, so a leftover one must not speak for the lock such a host holds.
 * - An owner that is alive keeps its lock however old it is: a suspended host resumes and writes.
 *
 * Whatever the record cannot settle falls back to proper-lockfile's 10 s.
 */
import { execFile } from "node:child_process";
import { readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { promisify } from "node:util";
import { check, lock } from "proper-lockfile";
import { z } from "zod";
import { parseElapsed } from "./listing/terminal-pis";

const STALE_MS = 10_000;
/** proper-lockfile refreshes the lock's mtime every `update` ms. */
const LOCK_OPTIONS = { realpath: false, stale: STALE_MS, update: 5_000, retries: 0 } as const;
/** An acquire takes milliseconds, so waiting about a second for another one is plenty. */
const TAKE_RETRIES = { retries: 20, factor: 1, minTimeout: 50, maxTimeout: 50 } as const;
/** `ps` reports elapsed time in whole seconds. */
const START_TOLERANCE_MS = 5_000;

const STARTED_AT = Date.now() - process.uptime() * 1000;

const LockId = z.object({ ino: z.number(), birthtimeMs: z.number() });
const LockOwner = z.object({
  pid: z.number().int().positive(),
  /** Epoch ms. Tells the owner from a later process with its pid. */
  startedAt: z.number(),
  /** A pid means nothing on another machine or in another container. */
  hostname: z.string(),
  lock: LockId,
});
type LockOwner = z.infer<typeof LockOwner>;

const run = promisify(execFile);
const lockPath = (file: string) => `${file}.lock`;
const ownerPath = (file: string) => `${file}.lock.owner`;

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

export function isLockedError(error: unknown): boolean {
  return errorCode(error) === "ELOCKED";
}

async function readOwner(file: string): Promise<LockOwner | undefined> {
  try {
    return LockOwner.parse(JSON.parse(await readFile(ownerPath(file), "utf8")));
  } catch {
    return undefined;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Any other error (EPERM: another user's process) means it exists.
    return errorCode(error) !== "ESRCH";
  }
}

async function startedWhenRecorded(owner: LockOwner): Promise<boolean> {
  try {
    const { stdout } = await run("ps", ["-o", "etime=", "-p", String(owner.pid)]);
    const seconds = parseElapsed(stdout);
    if (seconds === undefined) return false;
    return Math.abs(Date.now() - seconds * 1000 - owner.startedAt) <= START_TOLERANCE_MS;
  } catch {
    return false;
  }
}

/** What the owner record says about the lock; `unknown` leaves it to the lock's age. */
async function ownerState(file: string): Promise<"dead" | "alive" | "unknown"> {
  const [owner, dir] = await Promise.all([
    readOwner(file),
    stat(lockPath(file)).catch(() => undefined),
  ]);
  if (owner === undefined || dir === undefined) return "unknown";
  if (owner.hostname !== hostname()) return "unknown";
  if (owner.lock.ino !== dir.ino || owner.lock.birthtimeMs !== dir.birthtimeMs) return "unknown";
  if (!isAlive(owner.pid)) return "dead";
  // A fresh lock is held either way; only an old one needs `ps`.
  if (dir.mtimeMs >= Date.now() - STALE_MS) return "unknown";
  return (await startedWhenRecorded(owner)) ? "alive" : "unknown";
}

async function writeOwner(file: string): Promise<void> {
  const { ino, birthtimeMs } = await stat(lockPath(file));
  const owner: LockOwner = {
    pid: process.pid,
    startedAt: STARTED_AT,
    hostname: hostname(),
    lock: { ino, birthtimeMs },
  };
  await writeFile(ownerPath(file), JSON.stringify(owner), { mode: 0o600 });
}

/** Whether a canopy host holds the file's lock. */
export async function isSessionLocked(file: string): Promise<boolean> {
  const state = await ownerState(file);
  if (state !== "unknown") return state === "alive";
  return check(file, { realpath: false, stale: STALE_MS }).catch(() => false);
}

/**
 * Takes the lock and answers its release. Throws an error {@link isLockedError} knows when another
 * host holds it. `onLost`: the lock was removed or taken while this host held it.
 */
export async function lockSession(
  file: string,
  onLost: (error: Error) => void,
): Promise<() => Promise<void>> {
  // Its own name, not `lockfilePath`: proper-lockfile keeps one lock per file name in a process.
  const endTake = await lock(`${file}.take`, {
    ...LOCK_OPTIONS,
    retries: TAKE_RETRIES,
    // This host was suspended while it took the lock; the lock itself still decides who holds it.
    onCompromised: () => {},
  });
  try {
    const state = await ownerState(file);
    if (state === "alive") {
      throw Object.assign(new Error("Lock file is held by a live host"), { code: "ELOCKED" });
    }
    if (state === "dead") {
      await rmdir(lockPath(file)).catch((error: unknown) => {
        if (errorCode(error) !== "ENOENT") throw error;
      });
    }
    const release = await lock(file, { ...LOCK_OPTIONS, onCompromised: onLost });
    // Without a record the lock still holds; it only frees up 10 s after a crash instead of at once.
    await writeOwner(file).catch(() => {});
    return async () => {
      if ((await readOwner(file))?.pid === process.pid) await rm(ownerPath(file), { force: true });
      await release();
    };
  } finally {
    await endTake().catch(() => {});
  }
}
