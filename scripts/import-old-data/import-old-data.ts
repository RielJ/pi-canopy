/**
 * One-time import of the old server's projects, settings and tasks into core's `canopy.sqlite`.
 * Old trees and threads are not imported. Safe to run again: see `write-data.ts`.
 *
 * Run: `just import-old-data [--dry-run] [--from-data <dir>] [--from-config <dir>] [--to <dir>]`.
 * `--from-data` and `--from-config` default to the old server's folders, `--to` to core's data
 * folder. `--dry-run` runs the import on a temporary copy of the target and deletes the copy.
 *
 * Prints counts and ids only, never a value from the data.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { defaultServerPaths } from "@/app/config";
import { createLastSeenStore } from "@/features/skills/last-seen";
import { openStore } from "@/features/store/store";
import { openReadOnly, type OldData, readOldData, type Skipped } from "./read-old-data";
import { writeData, type WriteResult } from "./write-data";

const LAST_SEEN_FILE = "skills-last-seen.json";

/** A copy of the target for the dry run, or an empty folder when there is no target yet. */
async function copyTarget(targetDb: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "canopy-import-"));
  if (existsSync(targetDb)) {
    const db = openReadOnly(targetDb);
    try {
      db.prepare("VACUUM INTO ?").run(join(dir, "canopy.sqlite"));
    } finally {
      db.close();
    }
  }
  return dir;
}

async function importInto(dataDir: string, data: OldData): Promise<WriteResult> {
  const store = await openStore({ path: join(dataDir, "canopy.sqlite") });
  try {
    return writeData({ store, data });
  } finally {
    store.close();
  }
}

/** Core reads the same file. It is copied only to a folder that has none, so core's file wins. */
async function importLastSeen({
  data,
  to,
  dryRun,
  projectIds,
}: {
  data: OldData;
  to: string;
  dryRun: boolean;
  projectIds: ReadonlyMap<string, string>;
}): Promise<string> {
  if (data.lastSeen === undefined) return "none";
  if (existsSync(join(to, LAST_SEEN_FILE))) return "already in the target folder";
  const lists = Object.entries(data.lastSeen);
  if (!dryRun) {
    const lastSeen = createLastSeenStore();
    for (const [key, skills] of lists) {
      await lastSeen.record(projectIds.get(key) ?? key, Object.values(skills));
    }
    await lastSeen.load(to);
  }
  return `${lists.length} lists imported`;
}

function report({
  data,
  result,
  lastSeen,
  dryRun,
}: {
  data: OldData;
  result: WriteResult;
  lastSeen: string;
  dryRun: boolean;
}): string {
  const { projects, tasks, denyLists } = result;
  const skipped: readonly Skipped[] = [...data.skipped, ...result.skipped];
  return [
    dryRun ? "Dry run: nothing was written." : "Import done.",
    `projects: ${projects.imported} imported (${projects.removed} removed, ${projects.withSettings} with settings), ${projects.already} already there`,
    `tasks: ${tasks.imported} imported (${tasks.open} open, ${tasks.done} done, ${tasks.dropped} dropped), ${tasks.already} already there`,
    `links to old threads dropped: ${result.droppedLinks}`,
    `blockers naming a task core does not have: ${result.missingBlockers}`,
    `global settings: ${result.global}`,
    `small model: ${result.smallModel}`,
    `deny lists: ${denyLists.imported} imported, ${denyLists.already} already there`,
    `skills last seen: ${lastSeen}`,
    `no place in core: ${data.unplaced.plans} plans, ${data.unplaced.taskReplays} task request ids, ${data.unplaced.addRequests} project request ids`,
    `settings fields with no place in core: ${data.unknownFields.join(", ") || "none"}`,
    `skipped: ${skipped.length}`,
    ...skipped.map((each) => `  ${each.what} ${each.id}: ${each.reason}`),
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      "from-data": { type: "string" },
      "from-config": { type: "string" },
      to: { type: "string" },
    },
  });
  const dryRun = values["dry-run"];
  const old = defaultServerPaths({ env: {} });
  const to = values.to ?? defaultServerPaths().dataDir;
  const data = readOldData({
    dataDir: values["from-data"] ?? old.dataDir,
    configDir: values["from-config"] ?? old.configDir,
  });

  let result: WriteResult;
  if (dryRun) {
    const copy = await copyTarget(join(to, "canopy.sqlite"));
    try {
      result = await importInto(copy, data);
    } finally {
      await rm(copy, { recursive: true, force: true });
    }
  } else {
    await mkdir(to, { recursive: true, mode: 0o700 });
    result = await importInto(to, data);
  }
  const lastSeen = await importLastSeen({ data, to, dryRun, projectIds: result.projectIds });
  process.stdout.write(report({ data, result, lastSeen, dryRun }));
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `import-old-data: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
