/**
 * The pi packages of a project and of the user (install spec FR-32), read with pi's own
 * `SettingsManager` and `DefaultPackageManager`.
 *
 * Detection is read-only: the settings manager sits on a storage that hands pi the two settings
 * files' text and drops every write, and nothing here installs a package or runs package code.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { InstallScope, InstalledBy } from "@pi-canopy/shared/installs/install";
import { listPackageRecords, scopeDirs, unversionedSource } from "@/features/installs/records";
import { piScopeOf } from "./package-id";

type SettingsStorage = Parameters<typeof SettingsManager.fromStorage>[0];

/** One package named in a scope's settings and installed on disk. */
export type ScopedPackage = {
  readonly scope: InstallScope;
  /** As written in `settings.json`, e.g. `npm:pi-foo@1.2.3`. */
  readonly source: string;
  /** The installed package's root folder. */
  readonly path: string;
  /** `canopy` when the scope's `canopy-installs.json` has a record for it (FR-24). */
  readonly installedBy: InstalledBy;
};

const SCOPES: readonly InstallScope[] = ["global", "project"];

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** pi's view of one project's packages: its settings and a package manager over them. */
export type PiPackages = {
  readonly settings: SettingsManager;
  readonly manager: DefaultPackageManager;
};

/**
 * A package manager over the user's and the project's `settings.json`, as read now. The project
 * counts as trusted: pi-canopy works only in projects the user added.
 */
export async function readPiPackages({
  homeDir,
  projectPath,
}: {
  homeDir: string;
  projectPath: string;
}): Promise<PiPackages> {
  const agentDir = scopeDirs({ scope: "global", homeDir }).piDir;
  const [globalText, projectText] = await Promise.all([
    readText(join(agentDir, "settings.json")),
    readText(join(scopeDirs({ scope: "project", projectPath, homeDir }).piDir, "settings.json")),
  ]);
  const storage: SettingsStorage = {
    withLock(scope, fn) {
      fn(scope === "global" ? globalText : projectText);
    },
  };
  const settings = SettingsManager.fromStorage(storage, { projectTrusted: true });
  const manager = new DefaultPackageManager({
    cwd: projectPath,
    agentDir,
    settingsManager: settings,
    commandOutput: "capture",
  });
  return { settings, manager };
}

function sourceOf(entry: string | { readonly source: string }): string {
  return typeof entry === "string" ? entry : entry.source;
}

/**
 * Every installed package of both scopes, global first, in settings order. A package named in
 * both settings files is listed once per scope. A package not installed yet is left out.
 */
export async function listScopedPackages({
  homeDir,
  projectPath,
  pi,
}: {
  homeDir: string;
  projectPath: string;
  /** Default: {@link readPiPackages}. */
  pi?: PiPackages;
}): Promise<ScopedPackage[]> {
  const { settings, manager } = pi ?? (await readPiPackages({ homeDir, projectPath }));
  const found: ScopedPackage[] = [];
  for (const scope of SCOPES) {
    const entries =
      (scope === "global" ? settings.getGlobalSettings() : settings.getProjectSettings())
        .packages ?? [];
    if (entries.length === 0) continue;
    const records = await listPackageRecords(scopeDirs({ scope, projectPath, homeDir }).piDir);
    for (const entry of entries) {
      const source = sourceOf(entry);
      const path = manager.getInstalledPath(source, piScopeOf(scope));
      if (path === undefined) continue;
      const installedBy = records.has(unversionedSource(source)) ? "canopy" : "local";
      found.push({ scope, source, path, installedBy });
    }
  }
  return found;
}
