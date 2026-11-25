/**
 * One server per data dir. Two servers on one `harness.sqlite` would each run the same
 * conversations, so `runServer` takes this lock before the harness opens and keeps it until it
 * exits.
 *
 * The lock is a `proper-lockfile` lock directory, `<dataDir>/server.lock`. Its owner refreshes the
 * mtime every `staleMs / 2`; a lock that has not been refreshed for `staleMs` (its owner crashed)
 * is reclaimed by the next acquire. Next to it, `<dataDir>/server.json` names the owner
 * (`{ pid, port, release }`) for the refusal message and for `scripts/release.sh`, which signals
 * that pid after it swaps the release.
 */
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";

/** Default stale time: proper-lockfile's own default. */
const DEFAULT_STALE_MS = 10_000;

const ServerInfoSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int(),
  release: z.string().nullable(),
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

function isLockedError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ELOCKED";
}

/**
 * Takes the data dir lock and writes `server.json` with this process's `pid`, `port` and
 * `release`.
 *
 * A held lock whose `server.json` names a live process (not this one) is refused at once with
 * {@link DataDirLockedError}. A held lock whose owner is gone is a crash leftover: this waits up to
 * `staleMs` for it to go stale, then reclaims it.
 */
export async function acquireDataDirLock({
  dataDir,
  port,
  release,
  staleMs = DEFAULT_STALE_MS,
  pid = process.pid,
  onCompromised = () => {},
}: {
  dataDir: string;
  port: number;
  release: string | null;
  staleMs?: number;
  /** Default: `process.pid`. Tests pass a fake pid. */
  pid?: number;
  /**
   * Called when the lock was lost and taken again, or could not be taken again (`error` set):
   * a refresh missed the stale window, for example after the laptop slept.
   */
  onCompromised?: (event: { readonly reacquired: boolean; readonly error: Error }) => void;
}): Promise<DataDirLock> {
  const target = lockPath(dataDir);
  // The lock directory is the lock; there is no file to lock, so do not resolve a real path.
  const options = { realpath: false, stale: staleMs, lockfilePath: target } as const;
  let unlock: (() => Promise<void>) | undefined;
  let released = false;

  async function take(retries: number): Promise<() => Promise<void>> {
    return lockfile.lock(dataDir, {
      ...options,
      retries: { retries, minTimeout: 250, maxTimeout: 1_000 },
      // proper-lockfile's default throws out of a timer and kills the process. A missed refresh
      // (laptop sleep longer than staleMs) is not a reason to drop the server: take it again.
      onCompromised: (error) => {
        unlock = undefined;
        if (released) return;
        take(0).then(
          (next) => {
            unlock = next;
            onCompromised({ reacquired: true, error });
          },
          (retakeError: unknown) =>
            onCompromised({
              reacquired: false,
              error: retakeError instanceof Error ? retakeError : error,
            }),
        );
      },
    });
  }

  try {
    unlock = await take(0);
  } catch (error) {
    if (!isLockedError(error)) throw error;
    const owner = await readServerInfo(dataDir);
    if (owner !== undefined && owner.pid !== pid && isAlive(owner.pid)) {
      throw new DataDirLockedError(
        `another pi-canopy server (pid ${owner.pid}, port ${owner.port}) is using ${dataDir}`,
      );
    }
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

  await writeFileAtomic(
    serverInfoPath(dataDir),
    `${JSON.stringify({ pid, port, release } satisfies ServerInfo)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );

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
