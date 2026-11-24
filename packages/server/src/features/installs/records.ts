/**
 * Install records (install spec FR-24): what pi-canopy installed, so Update and Uninstall touch only
 * those items. Everything else in the scanned folders is `local` and never changed.
 *
 * - A skill: `.canopy-install.json` inside the skill folder. It moves and dies with the folder.
 * - A package: `canopy-installs.json` in the scope's pi folder (`<project>/.pi` or `~/.pi/agent`),
 *   keyed by the package source without its version (`npm:pi-foo`, or the git URL).
 *
 * Readers treat a missing or unparsable record as "not ours": a broken file never makes a
 * hand-written item deletable.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { InstallScope } from "@pi-canopy/shared/installs/install";
import { z } from "zod";

export const SKILL_RECORD_FILE = ".canopy-install.json";
export const PACKAGE_RECORDS_FILE = "canopy-installs.json";

/** FR-22. */
export const SkillRecordSchema = z.object({
  version: z.literal(1),
  /** The source as typed or picked: `owner/repo`, a GitHub URL. */
  source: z.string().min(1),
  /** The skill's name in its source; the folder name differs after a rename (FR-17). */
  skill: z.string().min(1),
  /** Pinned git commit (FR-12). */
  commit: z.string().min(1),
  scope: z.enum(["global", "project"]),
  installedAt: z.number().int(),
});
export type SkillRecord = z.infer<typeof SkillRecordSchema>;

/** FR-23. The scope is the folder the records file lives in. */
export const PackageRecordSchema = z.object({
  /** Pinned source written to pi's settings, e.g. `npm:pi-foo@1.2.3` (FR-13). */
  source: z.string().min(1),
  version: z.string().min(1),
  scriptsAllowed: z.boolean(),
  installedAt: z.number().int(),
});
export type PackageRecord = z.infer<typeof PackageRecordSchema>;

const PackageRecordsSchema = z.object({
  version: z.literal(1),
  packages: z.record(z.string(), PackageRecordSchema),
});
type PackageRecords = z.infer<typeof PackageRecordsSchema>;

const EMPTY_RECORDS: PackageRecords = { version: 1, packages: {} };

/** The pi folders of each scope. `homeDir` defaults to `os.homedir()`; tests pass a temp folder. */
export type ScopeDirs = {
  /** `<project>/.pi` or `~/.pi/agent`: pi settings, npm and git installs, package records. */
  readonly piDir: string;
  /** Where canopy installs skills: `<project>/.pi/skills` or `~/.pi/agent/skills` (FR-11). */
  readonly skillsDir: string;
};

export function scopeDirs({
  scope,
  projectPath,
  homeDir = homedir(),
}: {
  scope: InstallScope;
  /** Required for `project`; ignored for `global`. */
  projectPath?: string;
  homeDir?: string;
}): ScopeDirs {
  if (scope === "global") {
    const piDir = join(homeDir, ".pi", "agent");
    return { piDir, skillsDir: join(piDir, "skills") };
  }
  if (projectPath === undefined) throw new Error("scopeDirs: a project scope needs projectPath");
  const piDir = join(projectPath, ".pi");
  return { piDir, skillsDir: join(piDir, "skills") };
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** Write via a temp file and rename, so a crash never leaves half a record. */
async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temp, path);
}

/** The skill folder's record, or undefined when the skill was not installed by canopy. */
export async function readSkillRecord(skillDir: string): Promise<SkillRecord | undefined> {
  const parsed = SkillRecordSchema.safeParse(await readJson(join(skillDir, SKILL_RECORD_FILE)));
  return parsed.success ? parsed.data : undefined;
}

export function writeSkillRecord(skillDir: string, record: SkillRecord): Promise<void> {
  return writeJsonAtomic(join(skillDir, SKILL_RECORD_FILE), record);
}

async function readPackageRecords(piDir: string): Promise<PackageRecords> {
  const parsed = PackageRecordsSchema.safeParse(await readJson(join(piDir, PACKAGE_RECORDS_FILE)));
  return parsed.success ? parsed.data : EMPTY_RECORDS;
}

/** Every package canopy installed in this scope, keyed by source without version. */
export async function listPackageRecords(
  piDir: string,
): Promise<ReadonlyMap<string, PackageRecord>> {
  return new Map(Object.entries((await readPackageRecords(piDir)).packages));
}

/**
 * The package's source without its version: `npm:pi-foo@1.2.3` → `npm:pi-foo`,
 * `npm:@scope/pi-foo@1.2.3` → `npm:@scope/pi-foo`. Git and local sources are returned unchanged.
 */
export function unversionedSource(source: string): string {
  const npm = /^npm:(@[^/@]+\/[^@]+|[^@]+)(?:@.*)?$/.exec(source);
  return npm?.[1] === undefined ? source : `npm:${npm[1]}`;
}

/**
 * Set or clear (`record` undefined) one package's record. Callers serialize writes per scope
 * (FR-22's per-scope queue); this function does not lock.
 */
export async function setPackageRecord({
  piDir,
  key,
  record,
}: {
  piDir: string;
  key: string;
  record: PackageRecord | undefined;
}): Promise<void> {
  const current = await readPackageRecords(piDir);
  const packages = { ...current.packages };
  if (record === undefined) delete packages[key];
  else packages[key] = record;
  if (Object.keys(packages).length === 0) {
    await rm(join(piDir, PACKAGE_RECORDS_FILE), { force: true });
    return;
  }
  await writeJsonAtomic(join(piDir, PACKAGE_RECORDS_FILE), { version: 1, packages });
}
