import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ExtensionSource } from "@pi-canopy/shared/extensions/extension-view";
import { z } from "zod";

/**
 * One extension found on disk. Detection lists and reads files only; it never runs extension code
 * (FR-E1).
 */
export interface DetectedExtension {
  /** Stable id: `<source>:<name>` (`package:<settings source>` for packages). */
  readonly id: string;
  readonly path: string;
  readonly source: ExtensionSource;
  /**
   * One line about the extension: its `package.json` `description`, or the first comment at the
   * top of its file (`index.ts`/`index.js` for a folder). Absent when neither exists.
   */
  readonly description?: string;
}

const EXTENSION_FILE = new Set([".ts", ".js"]);
const MAX_DESCRIPTION = 200;

const PackageDescriptionSchema = z.object({ description: z.string() });

/** A description cut to one line of at most {@link MAX_DESCRIPTION} characters, or undefined. */
function oneLine(text: string): string | undefined {
  const line = text.replace(/\s+/g, " ").trim();
  if (line === "") return undefined;
  return line.length <= MAX_DESCRIPTION ? line : `${line.slice(0, MAX_DESCRIPTION - 1)}…`;
}

/**
 * The first paragraph of the comment at the top of `source` (after a shebang): a `/* *\/` block
 * or a run of `//` lines. Lines starting with `@` (JSDoc tags, `@ts-` directives) are skipped.
 */
function leadingComment(source: string): string | undefined {
  const text = source.replace(/^#![^\n]*\n/, "").trimStart();
  const block = /^\/\*([\s\S]*?)\*\//.exec(text);
  const lines =
    block?.[1] === undefined
      ? lineComments(text)
      : block[1].split("\n").map((line) => line.replace(/^\s*\*+\s?/, "").trim());
  const paragraph: string[] = [];
  for (const line of lines) {
    if (line.startsWith("@")) continue;
    if (line === "") {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(line);
  }
  return oneLine(paragraph.join(" "));
}

function lineComments(text: string): string[] {
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*\/\/+\s?(.*)$/.exec(line);
    if (match?.[1] === undefined) break;
    lines.push(match[1].trim());
  }
  return lines;
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

async function packageDescription(dir: string): Promise<string | undefined> {
  const text = await readText(join(dir, "package.json"));
  if (text === undefined) return undefined;
  try {
    const parsed = PackageDescriptionSchema.safeParse(JSON.parse(text));
    return parsed.success ? oneLine(parsed.data.description) : undefined;
  } catch {
    return undefined;
  }
}

async function fileDescription(path: string): Promise<string | undefined> {
  const text = await readText(path);
  return text === undefined ? undefined : leadingComment(text);
}

/** A folder's description: `package.json` first, then the top comment of `index.ts`/`index.js`. */
async function dirDescription(dir: string): Promise<string | undefined> {
  return (
    (await packageDescription(dir)) ??
    (await fileDescription(join(dir, "index.ts"))) ??
    (await fileDescription(join(dir, "index.js")))
  );
}

function withDescription(
  found: Omit<DetectedExtension, "description">,
  description: string | undefined,
): DetectedExtension {
  return description === undefined ? found : { ...found, description };
}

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
      const id = `${source}:${basename(entry.name, extname(entry.name))}`;
      found.push(withDescription({ id, path, source }, await fileDescription(path)));
    } else if (entry.isDirectory() && isExtensionDir(path)) {
      const id = `${source}:${entry.name}`;
      found.push(withDescription({ id, path, source }, await dirDescription(path)));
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
    if (path === undefined) continue;
    const description = await packageDescription(path);
    found.push(withDescription({ id: `package:${source}`, path, source: "package" }, description));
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
