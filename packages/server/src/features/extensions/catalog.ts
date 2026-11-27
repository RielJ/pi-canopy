/**
 * The extension catalog (loop factory FR-E2, FR-E3, FR-E7): what Settings lists for a project, and
 * the extensions whose tools the `pi-extensions` dispatcher registers at server start.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Cursor } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ExtensionView } from "@pi-canopy/shared/extensions/extension-view";
import {
  type GlobalSettings,
  isExtensionEnabled,
  type ProjectSettings,
  ProjectSettingsSchema,
} from "@pi-canopy/shared/projects/settings";
import { z } from "zod";
import { ProjectsDocs } from "@/features/projects/project-docs";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { scanSessionFamily } from "@/lib/durable/scan-session-family";
import { migrateExtensionId, migrateExtensionSwitches } from "./package-id";
import { builtInReplacement } from "./built-in";
import { type DetectedExtension, detectExtensions } from "./detect";
import type { ExtensionRef } from "./instances/instances";
import { type ExtensionRecording, recordExtension } from "./recorder/record";

/**
 * Every extension the dispatcher registers tools for: the global ones and those of every project in
 * `projectPaths`, once per path, kept by `isEnabled` when given. Built once at server start, so the tools of an extension added (or
 * a project added) after start are offered only after a restart. An enabled extension that is not
 * in the catalog still runs its hooks and section; only its tools need the restart.
 */
export async function buildCatalog(input: {
  readonly homeDir: string;
  readonly projectPaths: readonly string[];
  /** Keep only the extensions this accepts. Default: every detected extension. */
  readonly isEnabled?: (id: string) => boolean;
}): Promise<ExtensionRef[]> {
  const found = await Promise.all(
    // An empty project list still lists the global extensions and packages.
    (input.projectPaths.length === 0 ? [input.homeDir] : input.projectPaths).map((projectPath) =>
      detectExtensions({ homeDir: input.homeDir, projectPath }),
    ),
  );
  const byPath = new Map<string, ExtensionRef>();
  for (const detected of found.flat()) {
    if (input.isEnabled?.(detected.id) === false) continue;
    if (builtInReplacement(detected.id) !== undefined) continue;
    if (!byPath.has(detected.path))
      byPath.set(detected.path, { id: detected.id, path: detected.path });
  }
  return [...byPath.values()];
}

/** The part of a stored `canopy.projects` value the catalog reads. */
const StoredProjectsSchema = z.object({
  projects: z.array(
    z.object({ id: z.string(), path: z.string(), removedAt: z.number().optional() }),
  ),
});

/** The part of a stored `canopy.threads` row the catalog reads. */
const StoredThreadSchema = z.object({
  extensions: z.array(z.string()).optional(),
  deletedAt: z.number().optional(),
});

/** What the harness file says about extensions before the Harness opens. */
export type StartupState = {
  /** Live projects (no `removedAt`). */
  readonly projects: readonly { readonly id: string; readonly path: string }[];
  /** The extension ids stamped on live thread rows (FR-E8). */
  readonly threadExtensions: readonly string[];
};

/**
 * The live projects and the extensions stamped on live threads, read from the harness file before
 * the Harness opens (the dispatcher's tools are fixed when the registry is built). No file yet:
 * nothing.
 */
export async function readStartupState(input: {
  readonly harnessDb: string;
  readonly context: Context;
}): Promise<StartupState> {
  if (!existsSync(input.harnessDb)) return { projects: [], threadExtensions: [] };
  const storage = await openNodeSqliteStorage(input.harnessDb);
  try {
    const projects: { id: string; path: string }[] = [];
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanDocuments(
        { scope: { kind: "session" }, at: "current", kind: ProjectsDocs.definition.kind },
        100,
        cursor,
        input.context,
      );
      for (const record of page.items) {
        const stored = await storage.document(record.id, "current", input.context);
        const parsed = StoredProjectsSchema.safeParse(stored?.value);
        if (!parsed.success) continue;
        for (const project of parsed.data.projects) {
          if (project.removedAt === undefined)
            projects.push({ id: project.id, path: project.path });
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
    const threadExtensions = new Set<string>();
    const rows = await scanSessionFamily({
      storage,
      kind: ThreadDocs.definition.kind,
      context: input.context,
    });
    for (const row of rows) {
      const parsed = StoredThreadSchema.safeParse(row.value);
      if (!parsed.success || parsed.data.deletedAt !== undefined) continue;
      for (const id of parsed.data.extensions ?? []) threadExtensions.add(migrateExtensionId(id));
    }
    return { projects, threadExtensions: [...threadExtensions] };
  } finally {
    await storage.close(input.context);
  }
}

/** The paths of the live projects in the harness file. */
export async function readLiveProjectPaths(input: {
  readonly harnessDb: string;
  readonly context: Context;
}): Promise<string[]> {
  return (await readStartupState(input)).projects.map((project) => project.path);
}

/**
 * Whether an extension is switched on anywhere: in the global settings, in a live project's
 * settings (its switch over the global one, FR-E2), or on a live thread row. Only such an extension
 * is worth loading as a template at server start.
 */
export function enabledAnywhere(input: {
  readonly global: Pick<GlobalSettings, "extensions">;
  readonly projects: readonly Pick<ProjectSettings, "extensions">[];
  readonly threadExtensions: readonly string[];
}): (id: string) => boolean {
  const onThreads = new Set(input.threadExtensions);
  // `isExtensionEnabled` also takes skill switches, which this does not read.
  const global = { skills: {}, extensions: input.global.extensions };
  return (id) =>
    onThreads.has(id) ||
    isExtensionEnabled({ name: id, global }) ||
    input.projects.some((project) =>
      isExtensionEnabled({
        name: id,
        global,
        project: { skills: {}, extensions: project.extensions },
      }),
    );
}

/**
 * The extension switches of each project's settings file (`<projectSettingsDir>/<id>.json`). A file
 * that is missing or bad counts as no switches: the server reports it when it reads the settings.
 */
export async function readProjectSwitches(input: {
  readonly projectSettingsDir: string;
  readonly projectIds: readonly string[];
}): Promise<Pick<ProjectSettings, "extensions">[]> {
  return Promise.all(
    input.projectIds.map(async (id) => {
      try {
        const text = await readFile(join(input.projectSettingsDir, `${id}.json`), "utf8");
        const parsed = ProjectSettingsSchema.safeParse(JSON.parse(text));
        return parsed.success
          ? { extensions: migrateExtensionSwitches(parsed.data.extensions) }
          : { extensions: {} };
      } catch {
        return { extensions: {} };
      }
    }),
  );
}

/**
 * The extensions of a project, as their refs for a thread, enabled ones only, in detection order.
 * A package pi-canopy runs its own version of (`./built-in`) is never one.
 */
export function enabledRefs(
  detected: readonly DetectedExtension[],
  isEnabled: (id: string) => boolean,
): ExtensionRef[] {
  return detected
    .filter((d) => isEnabled(d.id) && builtInReplacement(d.id) === undefined)
    .map((d) => ({ id: d.id, path: d.path }));
}

/**
 * Settings' list for one project (FR-E1–E3): every detected extension with its switch (default off,
 * FR-E2). An enabled one carries the recorder's level and skipped calls; the recorder caches by
 * path, mtime and size, so a disabled one stays `unknown` and never runs. An enabled one with a
 * tool not in `loadedTools` (the dispatcher's tools from server start) gets `toolsNeedRestart`
 * (F19). Without `loadedTools` (no dispatcher built) nothing is flagged.
 */
export async function listExtensionViews(input: {
  readonly homeDir: string;
  readonly projectPath: string;
  readonly isEnabled: (id: string) => boolean;
  readonly record?: (path: string) => Promise<ExtensionRecording>;
  readonly loadedTools?: ReadonlySet<string>;
}): Promise<ExtensionView[]> {
  const { loadedTools } = input;
  const record = input.record ?? recordExtension;
  const detected = await detectExtensions({
    homeDir: input.homeDir,
    projectPath: input.projectPath,
  });
  return Promise.all(
    detected.map(async (d): Promise<ExtensionView> => {
      const enabled = input.isEnabled(d.id);
      const base = {
        id: d.id,
        path: d.path,
        source: d.source,
        scope: d.scope,
        installedBy: d.installedBy,
        enabled,
      } as const;
      const builtIn = builtInReplacement(d.id);
      if (builtIn !== undefined) return { ...base, level: "unknown", skipped: [], builtIn };
      if (!enabled) return { ...base, level: "unknown", skipped: [] };
      try {
        const recording = await record(d.path);
        const view: ExtensionView = {
          ...base,
          level: recording.level,
          skipped: [...recording.skipped],
        };
        const late = loadedTools !== undefined && recording.tools.some((t) => !loadedTools.has(t));
        return late ? { ...view, toolsNeedRestart: true } : view;
      } catch {
        return { ...base, level: "unsupported", skipped: [] };
      }
    }),
  );
}
