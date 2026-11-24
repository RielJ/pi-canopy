import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ExtensionSource } from "@pi-canopy/shared/extensions/extension-view";

/** One extension found on disk. Detection lists files only; it never runs extension code (FR-E1). */
export interface DetectedExtension {
  /** Stable id: `<source>:<name>` (`package:<settings source>` for packages). */
  readonly id: string;
  readonly path: string;
  readonly source: ExtensionSource;
}

const EXTENSION_FILE = new Set([".ts", ".js"]);

function isExtensionDir(dir: string): boolean {
  return (
    existsSync(join(dir, "index.ts")) ||
    existsSync(join(dir, "index.js")) ||
    existsSync(join(dir, "package.json"))
  );
}

async function listDir(dir: string, source: "global" | "project"): Promise<DetectedExtension[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: DetectedExtension[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isFile() && EXTENSION_FILE.has(extname(entry.name))) {
      found.push({ id: `${source}:${basename(entry.name, extname(entry.name))}`, path, source });
    } else if (entry.isDirectory() && isExtensionDir(path)) {
      found.push({ id: `${source}:${entry.name}`, path, source });
    }
  }
  return found.toSorted((a, b) => a.id.localeCompare(b.id));
}

function packageSources(settings: unknown): string[] {
  if (typeof settings !== "object" || settings === null || !("packages" in settings)) return [];
  const { packages } = settings;
  if (!Array.isArray(packages)) return [];
  const sources: string[] = [];
  for (const item of packages) {
    if (typeof item === "string") sources.push(item);
    else if (typeof item === "object" && item !== null && "source" in item) {
      if (typeof item.source === "string") sources.push(item.source);
    }
  }
  return sources;
}

/** The pi packages named in `<agentDir>/settings.json`, resolved by pi's own package manager. */
async function listPackages(agentDir: string, projectPath: string): Promise<DetectedExtension[]> {
  let settings: unknown;
  try {
    settings = JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8"));
  } catch {
    return [];
  }
  const manager = new DefaultPackageManager({
    cwd: projectPath,
    agentDir,
    settingsManager: SettingsManager.inMemory(),
    commandOutput: "capture",
  });
  const found: DetectedExtension[] = [];
  for (const source of packageSources(settings)) {
    const path = manager.getInstalledPath(source, "user");
    if (path !== undefined) found.push({ id: `package:${source}`, path, source: "package" });
  }
  return found;
}

/**
 * Lists the extensions in `~/.pi/agent/extensions`, `<project>/.pi/extensions`, and the pi
 * packages named in `~/.pi/agent/settings.json` (FR-E1). Reads directories only.
 */
export async function detectExtensions({
  homeDir,
  projectPath,
}: {
  homeDir: string;
  projectPath: string;
}): Promise<DetectedExtension[]> {
  const agentDir = join(homeDir, ".pi", "agent");
  const [global, project, packages] = await Promise.all([
    listDir(join(agentDir, "extensions"), "global"),
    listDir(join(projectPath, ".pi", "extensions"), "project"),
    listPackages(agentDir, projectPath),
  ]);
  return [...global, ...project, ...packages];
}
