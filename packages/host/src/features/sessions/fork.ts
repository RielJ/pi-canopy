/**
 * Writes a forked node's session file (option1-rewrite.md slice 34, SP2).
 *
 * pi's own forks do not fit: `SessionManager.forkFrom` copies every entry, abandoned branches
 * included, and `createBranchedSession` always mints a new session id. A fork here holds only the
 * path from the first entry to `leafId`, and keeps the source's session id when asked: Codex keys
 * its prompt cache by that id (it is the `prompt_cache_key` and two headers nothing can override),
 * and SP2 measured 87% cache hits for a fork with its parent's id against 30% with a new one.
 *
 * The source is only read (`readSessionFile`), because another session may be writing it. Entries
 * keep every field and their ids, so an entry id means the same message in the source and the fork.
 * The file is written whole under a temporary name and renamed, so a crash leaves either nothing
 * or a complete file. Two forks with one id in one millisecond would share a file name; callers
 * give each node its own `sessionDir`.
 *
 * Forking again into a folder that already holds a fork of `source` returns that fork: the caller
 * died after the file was written and before it recorded the path, and the fork may have grown
 * since.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readSessionFile } from "@/features/protocol/read-session";
import type { WireSessionEntry } from "@/features/protocol/session-entries";

export interface SessionForkOptions {
  readonly source: string;
  readonly cwd: string;
  readonly sessionDir: string;
  /** The fork ends with this entry; omit for the source's newest entry. */
  readonly leafId?: string;
  /** Keep the source's pi session id (prompt-cache reuse); otherwise the fork gets a new id. */
  readonly reuseSessionId: boolean;
  readonly now?: () => Date;
}

export class ForkSourceError extends Error {}

/** The fork's path. */
export async function writeSessionFork(options: SessionForkOptions): Promise<string> {
  const { source, cwd, sessionDir } = options;
  const existing = await forkIn(sessionDir, source);
  if (existing !== undefined) return existing;
  const contents = await readSessionFile(source);
  if (contents.header === undefined) {
    throw new ForkSourceError(`cannot fork ${source}: no session header`);
  }
  const path = branchTo(
    contents.entries.map(({ entry }) => entry),
    options.leafId,
    source,
  );
  const id = options.reuseSessionId ? contents.header.id : randomUUID();
  const timestamp = (options.now?.() ?? new Date()).toISOString();
  const header = { ...contents.header, id, timestamp, cwd, parentSession: source };
  const lines = [header, ...path].map((value) => `${JSON.stringify(value)}\n`).join("");

  await mkdir(sessionDir, { recursive: true });
  const file = join(sessionDir, `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, lines, { flag: "wx" });
  await rename(temporary, file);
  return file;
}

/** A session file in `sessionDir` forked from `source`, if there is one. */
async function forkIn(sessionDir: string, source: string): Promise<string | undefined> {
  const names = await readdir(sessionDir).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of names.filter((n) => n.endsWith(".jsonl")).toSorted()) {
    const file = join(sessionDir, name);
    const { header } = await readSessionFile(file);
    if (header?.parentSession === source) return file;
  }
  return undefined;
}

/** The entries from the first one to `leafId` (or the newest), oldest first. */
function branchTo(
  entries: readonly WireSessionEntry[],
  leafId: string | undefined,
  source: string,
): WireSessionEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const leaf = leafId === undefined ? entries.at(-1) : byId.get(leafId);
  if (leafId !== undefined && leaf === undefined) {
    throw new ForkSourceError(`cannot fork ${source}: no entry ${leafId}`);
  }
  const path: WireSessionEntry[] = [];
  const seen = new Set<string>();
  for (let entry = leaf; entry !== undefined;) {
    if (seen.has(entry.id)) throw new ForkSourceError(`cannot fork ${source}: a parent cycle`);
    seen.add(entry.id);
    path.push(entry);
    entry = entry.parentId === null ? undefined : byId.get(entry.parentId);
  }
  return path.reverse();
}
