/**
 * One server per data dir. Two servers on one `harness.sqlite` would each run the same
 * conversations, so `runServer` takes this lock before the harness opens and keeps it until it
 * exits.
 *
 * The lock is a `proper-lockfile` lock directory, `<dataDir>/server.lock`. Its owner refreshes the
 * mtime every `staleMs / 2`; a lock that has not been refreshed for `staleMs` (its owner crashed)
 * is reclaimed by the next acquire. Next to it, `<dataDir>/server.json` names the owner
 * (`{ pid, port, release, startedAt }`) for the refusal message and for `scripts/release.sh`,
 * which signals that pid after it swaps the release.
 *
 * A stale lock does not prove a crash: an owner whose event loop stopped for `staleMs` (the
 * laptop slept, the process was suspended) is alive and still has the harness open. So an acquire
 * is refused while `server.json` names a live process that started when `startedAt` says, however
 * old the lock is. `startedAt` is what tells the owner from an unrelated process that got its pid
 * after a reboot.
 */
import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import lockfile from "proper-lockfile";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";

/** Default stale time: proper-lockfile's own default. */
const DEFAULT_STALE_MS = 10_000;

/** `ps` reports elapsed time in whole seconds, read at two different moments. */
const START_TOLERANCE_MS = 5_000;

/** Tries to take the lock again after it was lost; they span about 5 s. */
const RETAKE_RETRIES = 6;

const ServerInfoSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int(),
  release: z.string().nullable(),
  /** When the process started, as `ps` reports it. Absent when `ps` could not say. */
  startedAt: z.number().optional(),
});

/** `<dataDir>/server.json`: the server that holds the lock. */
export type ServerInfo = z.infer<typeof ServerInfoSchema>;

/** Another live server holds the data dir. `runServer` prints the message and exits 1. */
export class DataDirLockedError extends Error {
  override readonly name = "DataDirLockedError";
}

export type DataDirLock = {
  /** Releases the lock and removes `server.json`. Safe to call twice. */
  release(): Promise<void>;
};

export function serverInfoPath(dataDir: string): string {
  return join(dataDir, "server.json");
}

function lockPath(dataDir: string): string {
  return join(dataDir, "server.lock");
}

/** `server.json`, or undefined when it is missing or unreadable. */
export async function readServerInfo(dataDir: string): Promise<ServerInfo | undefined> {
  try {
    const parsed = ServerInfoSchema.safeParse(
      JSON.parse(await readFile(serverInfoPath(dataDir), "utf8")),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `pid` names a live process (signal 0 checks without signalling). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

const run = promisify(execFile);

/**
 * When process `pid` started, in ms since the epoch, or undefined when `ps` cannot say. From
 * `ps -o etime=` (`[[dd-]hh:]mm:ss`), which macOS and Linux both print.
 */
export async function processStartedAt(pid: number): Promise<number | undefined> {
  try {
    const { stdout } = await run("ps", ["-o", "etime=", "-p", String(pid)]);
    const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(stdout.trim());
    if (match === null) return undefined;
    const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
    const elapsed = (((days ?? 0) * 24 + (hours ?? 0)) * 60 + (minutes ?? 0)) * 60 + (seconds ?? 0);
    return Date.now() - elapsed * 1000;
  } catch {
    return undefined;
  }
}

function isLockedError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ELOCKED";
}

/**
 * Takes the data dir lock and writes `server.json` with this process's `pid`, `port` and
 * `release`.
 *
 * Refused at once with {@link DataDirLockedError} when `server.json` names another live process:
 * one proven by its start time, whatever the lock's age, or any live pid while the lock is fresh.
 * A held lock whose owner is gone is a crash leftover: this waits up to `staleMs` for it to go
 * stale, then reclaims it. Except a lock this very pid left: `bun --watch` reloads the server in
 * the same process without waiting for its close, so that one is reclaimed at once.
 *
 * When this process loses the lock (a refresh missed the stale window) it takes the lock again
 * and writes `server.json` again, since a server that started and left meanwhile removed it.
 */
export async function acquireDataDirLock({
  dataDir,
  port,
  release,
  staleMs = DEFAULT_STALE_MS,
  pid = process.pid,
  startedAtOf = processStartedAt,
  onCompromised = () => {},
}: {
  dataDir: string;
  port: number;
  release: string | null;
  staleMs?: number;
  /** Default: `process.pid`. Tests pass a fake pid. */
  pid?: number;
  /** Default: {@link processStartedAt}. Tests pass a fake. */
  startedAtOf?: (pid: number) => Promise<number | undefined>;
  /**
   * Called when the lock was lost and taken again, or could not be taken again (`error` set):
   * a refresh missed the stale window, for example after the laptop slept. `heldByOther` means
   * another server has the data dir now; the caller must stop using it.
   */
  onCompromised?: (event: {
    readonly reacquired: boolean;
    readonly heldByOther: boolean;
    readonly error: Error;
  }) => void;
}): Promise<DataDirLock> {
  const target = lockPath(dataDir);
  // The lock directory is the lock; there is no file to lock, so do not resolve a real path.
  const options = { realpath: false, stale: staleMs, lockfilePath: target } as const;
  let unlock: (() => Promise<void>) | undefined;
  let released = false;
  const startedAt = await startedAtOf(pid);

  async function writeInfo(): Promise<void> {
    const info: ServerInfo = {
      pid,
      port,
      release,
      ...(startedAt === undefined ? {} : { startedAt }),
    };
    await writeFileAtomic(serverInfoPath(dataDir), `${JSON.stringify(info)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  /** Whether `owner` is another process that is alive and started when `server.json` says. */
  async function provenLive(owner: ServerInfo): Promise<boolean> {
    if (owner.pid === pid || owner.startedAt === undefined || !isAlive(owner.pid)) return false;
    const started = await startedAtOf(owner.pid);
    return started !== undefined && Math.abs(started - owner.startedAt) <= START_TOLERANCE_MS;
  }

  function refusal(owner: ServerInfo): DataDirLockedError {
    return new DataDirLockedError(
      `another pi-canopy server (pid ${owner.pid}, port ${owner.port}) is using ${dataDir}`,
    );
  }

  /** Takes a lost lock again and names this process in `server.json` again. */
  async function retake(error: Error): Promise<void> {
    try {
      const next = await take(RETAKE_RETRIES);
      if (released) {
        await next().catch(() => {});
        return;
      }
      unlock = next;
      await writeInfo();
      onCompromised({ reacquired: true, heldByOther: false, error });
    } catch (retakeError) {
      onCompromised({
        reacquired: false,
        heldByOther: isLockedError(retakeError),
        error: retakeError instanceof Error ? retakeError : error,
      });
    }
  }

  async function take(retries: number): Promise<() => Promise<void>> {
    return lockfile.lock(dataDir, {
      ...options,
      retries: { retries, minTimeout: 250, maxTimeout: 1_000 },
      // proper-lockfile's default throws out of a timer and kills the process. A missed refresh
      // (laptop sleep longer than staleMs) is not a reason to drop the server: take it again.
      onCompromised: (error) => {
        unlock = undefined;
        if (released) return;
        void retake(error);
      },
    });
  }

  // Before the lock: `take` reclaims a stale lock without asking whether its owner is alive.
  const named = await readServerInfo(dataDir);
  if (named !== undefined && (await provenLive(named))) throw refusal(named);

  try {
    unlock = await take(0);
  } catch (error) {
    if (!isLockedError(error)) throw error;
    const owner = await readServerInfo(dataDir);
    if (owner !== undefined && owner.pid !== pid && isAlive(owner.pid)) throw refusal(owner);
    if (owner?.pid === pid) await rm(target, { recursive: true, force: true });
    // The owner is gone: wait for its lock to go stale. Retries span a little over staleMs.
    try {
      unlock = await take(Math.ceil(staleMs / 500) + 4);
    } catch (retryError) {
      if (!isLockedError(retryError)) throw retryError;
      throw new DataDirLockedError(
        `another pi-canopy server is using ${dataDir} (its lock ${target} is still held)`,
      );
    }
  }

  await writeInfo();

  return {
    async release() {
      if (released) return;
      released = true;
      // Only remove server.json while it still names this process.
      if ((await readServerInfo(dataDir))?.pid === pid) {
        await rm(serverInfoPath(dataDir), { force: true });
      }
      const held = unlock;
      unlock = undefined;
      await held?.().catch(() => {});
    },
  };
}
