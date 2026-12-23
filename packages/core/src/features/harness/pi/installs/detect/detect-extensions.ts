import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { DenyEntry } from "@pi-canopy/host/protocol/deny-defaults";
import { z } from "zod";
import type { DetectedExtension } from "@/features/harness/port/extensions";
import { builtInReplacement } from "./built-in";
import { packageExtensionId } from "../packages/package-id";
import { listScopedPackages } from "../packages/packages";
import { denyReason } from "../switches/session-deny";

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
      const base = { id, path, source, scope: source, installedBy: "local" } as const;
      found.push(withDescription(base, await fileDescription(path)));
    } else if (entry.isDirectory() && isExtensionDir(path)) {
      const id = `${source}:${entry.name}`;
      const base = { id, path, source, scope: source, installedBy: "local" } as const;
      found.push(withDescription(base, await dirDescription(path)));
    }
  }
  return found.toSorted((a, b) => a.id.localeCompare(b.id));
}

/**
 * The pi packages named in `~/.pi/agent/settings.json` and `<project>/.pi/settings.json`, resolved
 * by pi's own package manager per scope (install FR-32).
 */
async function listPackages(homeDir: string, projectPath: string): Promise<DetectedExtension[]> {
  const packages = await listScopedPackages({ homeDir, projectPath });
  return Promise.all(
    packages.map(async ({ scope, source, path, installedBy }) =>
      withDescription(
        {
          id: packageExtensionId({ scope, source }),
          path,
          source: "package",
          scope,
          installedBy,
        },
        await packageDescription(path),
      ),
    ),
  );
}

/**
 * Lists the extensions in `~/.pi/agent/extensions`, `<project>/.pi/extensions`, and the pi
 * packages named in `~/.pi/agent/settings.json` and `<project>/.pi/settings.json` (FR-E1, install
 * FR-32). Reads directories and settings only. One on both deny lists never loads and says why; one
 * on the agents' list only says that agents run without it.
 */
export async function detectExtensions({
  homeDir,
  projectPath,
  deny,
}: {
  homeDir: string;
  projectPath: string;
  deny: {
    /** What the user's own session leaves out. */
    readonly session: readonly Pick<DenyEntry, "name" | "reason">[];
    /** What agents leave out. */
    readonly agents: readonly Pick<DenyEntry, "name" | "reason">[];
  };
}): Promise<DetectedExtension[]> {
  const agentDir = join(homeDir, ".pi", "agent");
  const [global, project, packages] = await Promise.all([
    listDir(join(agentDir, "extensions"), "global"),
    listDir(join(projectPath, ".pi", "extensions"), "project"),
    listPackages(homeDir, projectPath),
  ]);
  return [...global, ...project, ...packages].map((found) => {
    const agentsWithout = denyReason({ extension: found, deny: deny.agents });
    if (agentsWithout === undefined) return found;
    const denied = denyReason({ extension: found, deny: deny.session });
    if (denied === undefined) return { ...found, agentsWithout };
    const builtIn = builtInReplacement(found.id);
    return { ...found, denied, ...(builtIn === undefined ? {} : { builtIn }) };
  });
}
