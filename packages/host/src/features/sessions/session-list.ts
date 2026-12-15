/**
 * The Terminal's History (option1-rewrite.md, "Terminal tab"): every pi session saved for a cwd in
 * pi's own session folder, so a session started by `pi` in a terminal shows up too. Each one says
 * whether another writer has it: a canopy host's lock, or a terminal `pi` (`terminal-pis.ts`).
 */
import { readdir, realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { check } from "proper-lockfile";
import type { ResultIn, ServerToHost, SessionHolder } from "@/features/protocol/messages";
import type { Sdk } from "@/features/sdk/load-sdk";
import { claimFiles, findTerminalPis, type TerminalPi } from "./terminal-pis";

type ListedSession = ResultIn<typeof ServerToHost, "sessions.list">["sessions"][number];

/** proper-lockfile treats a lock this old as abandoned; matches the registry's `stale`. */
export const LOCK_STALE_MS = 10_000;

export interface SessionListDeps {
  sdk: Pick<Sdk, "SessionManager">;
  /** The `pi` processes running now; tests pass a fixed list. */
  terminalPis?: () => Promise<TerminalPi[]>;
  /** Whether a canopy host holds the file's lock; tests pass a stub. */
  lockedByCanopy?: (file: string) => Promise<boolean>;
}

const canopyLock = (file: string) =>
  check(file, { realpath: false, stale: LOCK_STALE_MS }).catch(() => false);

/** The sessions for `cwd` in `sessionDir` (default: pi's folder for it), newest first. */
export async function listSessions(
  deps: SessionListDeps,
  cwd: string,
  sessionDir?: string,
): Promise<ListedSession[]> {
  const [infos, pis] = await Promise.all([
    deps.sdk.SessionManager.list(cwd, sessionDir),
    (deps.terminalPis ?? findTerminalPis)(),
  ]);
  const real = await realCwds(infos.map((info) => info.cwd));
  const claims = claimFiles(
    pis,
    infos.map((info) => ({
      file: info.path,
      cwd: real.get(info.cwd) ?? info.cwd,
      modifiedAt: info.modified.getTime(),
    })),
  );
  const locked = deps.lockedByCanopy ?? canopyLock;
  const sessions = await Promise.all(
    infos.map(async (info): Promise<ListedSession> => {
      const busy = await holderOf(info.path, claims, locked);
      return {
        file: info.path,
        piSessionId: info.id,
        cwd: info.cwd,
        ...(info.name ? { name: info.name } : {}),
        firstMessage: info.firstMessage,
        messageCount: info.messageCount,
        modifiedAt: info.modified.toISOString(),
        ...(busy === undefined ? {} : { busy }),
      };
    }),
  );
  return sessions.toSorted((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
}

/**
 * Each cwd with symlinks resolved: a process's cwd comes back real (`lsof`, `/proc`), while pi's
 * header keeps the path it was given (`/var/…` against `/private/var/…` on macOS).
 */
async function realCwds(cwds: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(cwds)];
  const real = await Promise.all(unique.map((cwd) => realpath(cwd).catch(() => cwd)));
  return new Map(unique.map((cwd, index) => [cwd, real[index] ?? cwd]));
}

/** Who else writes `file`: a canopy lock wins over a terminal `pi`'s claim. */
async function holderOf(
  file: string,
  claims: ReadonlyMap<string, number>,
  lockedByCanopy: (file: string) => Promise<boolean>,
): Promise<SessionHolder | undefined> {
  if (await lockedByCanopy(file)) return { by: "canopy" };
  const pid = claims.get(file);
  return pid === undefined ? undefined : { by: "pi", pid };
}

/**
 * The terminal `pi` writing `file` now, if any: an open refuses such a file. Reads only the
 * mtimes of the session files beside it (pi keeps one folder per cwd), not their contents.
 */
export async function terminalPiFor(
  deps: Pick<SessionListDeps, "terminalPis">,
  file: string,
  cwd: string,
): Promise<number | undefined> {
  const realCwd = (await realCwds([cwd])).get(cwd) ?? cwd;
  const pis = (await (deps.terminalPis ?? findTerminalPis)()).filter((pi) => pi.cwd === realCwd);
  if (pis.length === 0) return undefined;
  const folder = dirname(file);
  const names = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".jsonl"));
  const files = await Promise.all(
    names.map(async (name) => {
      const path = join(folder, name);
      const info = await stat(path).catch(() => undefined);
      return info === undefined ? [] : [{ file: path, cwd: realCwd, modifiedAt: info.mtimeMs }];
    }),
  );
  return claimFiles(pis, files.flat()).get(file);
}
