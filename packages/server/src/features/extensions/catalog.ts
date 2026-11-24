/**
 * The extension catalog (loop factory FR-E2, FR-E3, FR-E7): what Settings lists for a project, and
 * the extensions whose tools the `pi-extensions` dispatcher registers at server start.
 */
import { existsSync } from "node:fs";
import type { Context } from "@earendil-works/chord/context";
import type { Cursor } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ExtensionView } from "@pi-canopy/shared/extensions/extension-view";
import { z } from "zod";
import { ProjectsDocs } from "@/features/projects/project-docs";
import { type DetectedExtension, detectExtensions } from "./detect";
import type { ExtensionRef } from "./instances/instances";
import { type ExtensionRecording, recordExtension } from "./recorder/record";

/**
 * Every extension the dispatcher registers tools for: the global ones and those of every project in
 * `projectPaths`, once per path. Built once at server start, so the tools of an extension added (or
 * a project added) after start are offered only after a restart. An enabled extension that is not
 * in the catalog still runs its hooks and section; only its tools need the restart.
 */
export async function buildCatalog(input: {
  readonly homeDir: string;
  readonly projectPaths: readonly string[];
}): Promise<ExtensionRef[]> {
  const found = await Promise.all(
    // An empty project list still lists the global extensions and packages.
    (input.projectPaths.length === 0 ? [input.homeDir] : input.projectPaths).map((projectPath) =>
      detectExtensions({ homeDir: input.homeDir, projectPath }),
    ),
  );
  const byPath = new Map<string, ExtensionRef>();
  for (const detected of found.flat()) {
    if (!byPath.has(detected.path))
      byPath.set(detected.path, { id: detected.id, path: detected.path });
  }
  return [...byPath.values()];
}

/** The part of a stored `canopy.projects` value the catalog reads. */
const StoredProjectsSchema = z.object({
  projects: z.array(z.object({ path: z.string(), removedAt: z.number().optional() })),
});

/**
 * The paths of the live projects in the harness file, read before the Harness opens (the
 * dispatcher's tools are fixed when the registry is built). No file yet: none.
 */
export async function readLiveProjectPaths(input: {
  readonly harnessDb: string;
  readonly context: Context;
}): Promise<string[]> {
  if (!existsSync(input.harnessDb)) return [];
  const storage = await openNodeSqliteStorage(input.harnessDb);
  try {
    const paths: string[] = [];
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
          if (project.removedAt === undefined) paths.push(project.path);
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
    return paths;
  } finally {
    await storage.close(input.context);
  }
}

/** The extensions of a project, as their refs for a thread, enabled ones only, in detection order. */
export function enabledRefs(
  detected: readonly DetectedExtension[],
  isEnabled: (id: string) => boolean,
): ExtensionRef[] {
  return detected.filter((d) => isEnabled(d.id)).map((d) => ({ id: d.id, path: d.path }));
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
      // Until install-detect: only global settings are read, so every package is global, and
      // nothing carries a canopy install record yet.
      const scope = d.source === "project" ? "project" : "global";
      const base = {
        id: d.id,
        path: d.path,
        source: d.source,
        scope,
        installedBy: "local",
        enabled,
      } as const;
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
