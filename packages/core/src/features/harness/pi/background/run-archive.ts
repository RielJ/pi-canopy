/**
 * Where canopy keeps background runs: `<dataDir>/bg-runs/<owner>/<runId>/`, where `owner` is the
 * session key that started the run (a pi node id or a Terminal tab id). superpowers keeps only its
 * newest 20 runs in `PI_MULTI_RUNS_DIR`, so a card would empty once it prunes.
 *
 * On first sight the server writes `origin` (the run's dir under `multi-runs/`) into the entry.
 * Once the run settles it copies the whole dir over, `run.json` included; from then on the entry
 * is read on its own. An entry without `run.json` is still read from its origin.
 */
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isSettled, type MultiRun, readRun, RUN_MANIFEST } from "./multi-runs-reader";

const ORIGIN_FILE = "origin";

export function bgRunsDir(dataDir: string): string {
  return join(dataDir, "bg-runs");
}

/** Owners (`terminal:<tabId>` too) and run ids become path segments: no separators, no `.` or `..`. */
function segment(value: string): string {
  if (!/^[\w.:-]+$/.test(value) || value === "." || value === "..") {
    throw new Error(`not a safe path segment: ${JSON.stringify(value)}`);
  }
  return value;
}

function entryDir(dataDir: string, owner: string, runId: string): string {
  return join(bgRunsDir(dataDir), segment(owner), segment(runId));
}

/** Records that `owner` started the run in `runDir`. Idempotent. Returns the run id. */
export async function noteRun(options: {
  dataDir: string;
  owner: string;
  runDir: string;
}): Promise<string> {
  const runId = basename(options.runDir);
  const dir = entryDir(options.dataDir, options.owner, runId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ORIGIN_FILE), options.runDir, { flag: "wx" }).catch((err: unknown) => {
    if (!(err instanceof Error && "code" in err && err.code === "EEXIST")) throw err;
  });
  return runId;
}

export interface OwnedRun {
  runId: string;
  /** Where the run's files are read from: the archive once copied, else the origin. */
  dir: string;
  archived: boolean;
  run: MultiRun;
}

/** Every run `owner` started that has a readable manifest, oldest first. */
export async function listRuns(dataDir: string, owner: string): Promise<OwnedRun[]> {
  const root = join(bgRunsDir(dataDir), segment(owner));
  let ids: string[];
  try {
    ids = await readdir(root);
  } catch {
    return [];
  }
  const runs: OwnedRun[] = [];
  for (const runId of ids.sort()) {
    const found = await readEntry(join(root, runId), runId);
    if (found !== undefined) runs.push(found);
  }
  return runs;
}

async function readEntry(dir: string, runId: string): Promise<OwnedRun | undefined> {
  const archived = await readRun(dir);
  if (archived !== undefined) return { runId, dir, archived: true, run: archived };
  const origin = await readOrigin(dir);
  if (origin === undefined) return undefined;
  const run = await readRun(origin);
  return run === undefined ? undefined : { runId, dir: origin, archived: false, run };
}

async function readOrigin(dir: string): Promise<string | undefined> {
  try {
    const text = (await readFile(join(dir, ORIGIN_FILE), "utf8")).trim();
    return text === "" ? undefined : text;
  } catch {
    return undefined;
  }
}

/**
 * Copies every settled, not yet archived run of `owner` into its entry. Returns the run ids it
 * copied. A run that is still going stays read from its origin.
 */
export async function archiveSettled(dataDir: string, owner: string): Promise<string[]> {
  const copied: string[] = [];
  for (const entry of await listRuns(dataDir, owner)) {
    if (entry.archived || !isSettled(entry.run)) continue;
    const target = entryDir(dataDir, owner, entry.runId);
    // `run.json` last: its presence marks the copy complete.
    await cp(entry.dir, target, {
      recursive: true,
      force: true,
      filter: (source) => basename(source) !== RUN_MANIFEST,
    });
    await cp(join(entry.dir, RUN_MANIFEST), join(target, RUN_MANIFEST), { force: true });
    copied.push(entry.runId);
  }
  return copied;
}
