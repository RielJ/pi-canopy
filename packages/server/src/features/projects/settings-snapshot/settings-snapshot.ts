/**
 * The one synchronous view of the project and global settings files (F49, F53, FR-Q1, FR-Q2,
 * FR-S2). Run settings, the build scheduler, `/status` and the skills section are built
 * synchronously, but the settings live in files read asynchronously, so this module keeps a snapshot.
 *
 * Freshness is the projects service's job, not the readers': every settings or registry write
 * awaits `refresh()` before it resolves (`createProjectService`'s `afterChange`), so a reader always
 * sees the last completed save. Boot awaits the first `refresh()` before serving (`gate`).
 *
 * Hand edits to the files are not seen: a future file watcher would call `refresh()`.
 */
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import {
  effectiveDefaultModel,
  type GlobalSettings,
  GlobalSettingsSchema,
  type ProjectSettings,
  type SkillMode,
} from "@pi-canopy/shared/projects/settings";
import type { Logger } from "pino";
import type { BuildLimits } from "@/features/build/queue";

/** What a refresh reads. `ProjectService` satisfies it. */
export type SettingsSource = {
  /** Resolves once the project registry is loaded, so `list()` is complete. */
  ready(): Promise<void>;
  /** Live projects; a removed project has no project level. */
  list(): readonly { readonly id: string }[];
  globalSettings(): Promise<GlobalSettings>;
  projectSettings(id: string): Promise<ProjectSettings | undefined>;
};

/** Effective skill modes for one project, keyed by skill name (the skills feature's shape). */
export type SkillSwitchMap = { readonly skills: Readonly<Record<string, SkillMode>> };

/** The synchronous readers. Each returns the last completed load. */
export type SettingsReader = {
  /** The project's default model, else the global one; undefined when neither is set. */
  defaultModel(projectId: string | undefined): ModelRef | undefined;
  /** The default build limit and each project's own `buildLimit`. */
  buildLimits(): BuildLimits;
  /** The project's skill modes over the global ones. */
  skillSwitches(projectId: string | undefined): SkillSwitchMap;
};

export type SettingsSnapshot = SettingsReader & {
  /**
   * Reload from the source. Resolves once the snapshot reflects a load that started at or after
   * this call. A failed load keeps the old snapshot and is logged. Never rejects.
   */
  refresh(): Promise<void>;
};

type Loaded = {
  readonly global: GlobalSettings;
  readonly perProject: ReadonlyMap<string, ProjectSettings>;
};

/** Defaults until the first load lands: 2 per project, no project limits. */
const EMPTY: Loaded = { global: GlobalSettingsSchema.parse({}), perProject: new Map() };

async function load(from: SettingsSource): Promise<Loaded> {
  await from.ready();
  const global = await from.globalSettings();
  const perProject = new Map<string, ProjectSettings>();
  for (const project of from.list()) {
    const own = await from.projectSettings(project.id);
    if (own !== undefined) perProject.set(project.id, own);
  }
  return { global, perProject };
}

/** `source` is read per refresh, so it may name a service built after this snapshot. */
export function createSettingsSnapshot({
  source,
  log,
}: {
  source: () => SettingsSource;
  log?: () => Logger | undefined;
}): SettingsSnapshot {
  let loaded = EMPTY;
  /** The number of the newest load started, and of the one `loaded` came from. */
  let started = 0;
  let applied = 0;

  const own = (projectId: string | undefined) =>
    projectId === undefined ? undefined : loaded.perProject.get(projectId);

  return {
    async refresh() {
      const version = ++started;
      try {
        const next = await load(source());
        // A slower, older load must not overwrite a newer one. When a newer one already landed,
        // the snapshot is at least as fresh as this load.
        if (version > applied) {
          loaded = next;
          applied = version;
        }
      } catch (error: unknown) {
        log?.()?.warn({ err: error }, "could not load project settings");
      }
    },
    defaultModel(projectId) {
      const { global } = loaded;
      return effectiveDefaultModel({ global, project: own(projectId) ?? {} }) ?? undefined;
    },
    buildLimits() {
      const { global, perProject } = loaded;
      return {
        globalCap: global.buildCap,
        projectLimit: (id) => perProject.get(id)?.buildLimit,
      };
    },
    skillSwitches(projectId) {
      return { skills: { ...loaded.global.skills, ...own(projectId)?.skills } };
    },
  };
}
