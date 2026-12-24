/**
 * Projects and settings in `canopy.sqlite`: the project records with their settings, the global
 * settings, and each harness's settings. The one module that reads and writes these tables. Every
 * read is synchronous, so a caller always sees the last write.
 */
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ProjectId } from "@pi-canopy/shared/keys";
import type { Project } from "@pi-canopy/shared/projects/project";
import {
  type GlobalSettingsView,
  GlobalSettingsViewSchema,
  type ProjectSettingsView,
  ProjectSettingsViewSchema,
} from "@pi-canopy/shared/settings/project-settings";
import {
  type DenyEntry,
  DenyListSchema,
  type HostClass,
} from "@pi-canopy/shared/settings/pi-panel";
import { ModelRefSchema, type ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import type { Store } from "@/features/store/store";

export type ProjectPatch = {
  readonly path?: string | undefined;
  readonly name?: string | undefined;
  readonly baseBranch?: string | undefined;
  readonly lastUsedAt?: number | undefined;
  /** `null` restores a removed project. */
  readonly removedAt?: number | null | undefined;
};

const HarnessSettingsSchema = z.object({
  /** Absent: none picked. */
  smallModel: ModelRefSchema.optional(),
  /** A host class without a list uses the harness's default. */
  denyLists: z
    .object({ interactive: DenyListSchema.optional(), tree: DenyListSchema.optional() })
    .default({}),
});
export type HarnessSettings = z.infer<typeof HarnessSettingsSchema>;

const WorktreeRepoSchema = z.object({ repo_path: z.string() });

export interface SettingsStore {
  /** Runs `fn` in one store transaction. */
  transaction<T>(fn: () => T): T;
  /** Live projects, last used first. */
  listProjects(): Project[];
  /** Live or removed. */
  getProject(id: ProjectId): Project | undefined;
  /** Live or removed. `path` is a realpath. */
  projectAt(path: string): Project | undefined;
  /**
   * The skill modes and extension switches of a session in `folder`: its project's over the global
   * ones. `folder` is a project's folder or a worktree core made; any other has the global ones.
   */
  switchesAt(folder: string): Pick<GlobalSettingsView, "skills" | "extensions">;
  /** A new project with default settings. */
  insertProject(project: Project): Project;
  /** `undefined` when there is no such project. */
  updateProject(args: {
    readonly id: ProjectId;
    readonly patch: ProjectPatch;
  }): Project | undefined;
  /** `name` and `baseBranch` come from the record. Answers for a removed project too. */
  projectSettings(id: ProjectId): ProjectSettingsView | undefined;
  /** Writes `name` and `baseBranch` back to the record. `undefined` without a live project. */
  putProjectSettings(args: {
    readonly id: ProjectId;
    readonly settings: ProjectSettingsView;
  }): ProjectSettingsView | undefined;
  globalSettings(): GlobalSettingsView;
  putGlobalSettings(settings: GlobalSettingsView): GlobalSettingsView;
  harnessSettings(harness: HarnessId): HarnessSettings;
  /** `null` clears it. */
  putSmallModel(args: { readonly harness: HarnessId; readonly smallModel: ModelRef | null }): void;
  putDenyList(args: {
    readonly harness: HarnessId;
    readonly hostClass: HostClass;
    readonly entries: readonly DenyEntry[];
  }): void;
}

const ProjectRowSchema = z
  .object({
    id: z.string().min(1),
    path: z.string(),
    name: z.string(),
    base_branch: z.string(),
    created_at: z.number(),
    last_used_at: z.number(),
    removed_at: z.number().nullable(),
  })
  .transform((row): Project => ({
    id: row.id,
    path: row.path,
    name: row.name,
    baseBranch: row.base_branch,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    ...(row.removed_at === null ? {} : { removedAt: row.removed_at }),
  }));

/** The `settings` column: a JSON object, checked against the view's schema by the reader. */
const SettingsRowSchema = z.object({
  settings: z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(z.looseObject({})),
});

const PROJECT_COLUMNS = "id, path, name, base_branch, created_at, last_used_at, removed_at";

export function createSettingsStore({
  store,
  defaultHarness,
}: {
  store: Store;
  /** The harness of settings nobody has saved yet. */
  defaultHarness: HarnessId;
}): SettingsStore {
  const { db } = store;

  const project = (row: unknown): Project | undefined =>
    row === undefined ? undefined : ProjectRowSchema.parse(row);

  const getProject = (id: ProjectId): Project | undefined =>
    project(db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`).get(id));

  const projectAt = (path: string): Project | undefined =>
    project(db.prepare(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE path = ?`).get(path));

  /** The repo of the worktree at `path`. Its row is written before a session opens in it. */
  const repoOfWorktree = (path: string): string | undefined => {
    const row = db.prepare("SELECT repo_path FROM worktrees WHERE path = ? LIMIT 1").get(path);
    return row === undefined ? undefined : WorktreeRepoSchema.parse(row).repo_path;
  };

  const updateProject: SettingsStore["updateProject"] = ({ id, patch }) =>
    store.transaction(() => {
      const current = getProject(id);
      if (current === undefined) return undefined;
      const removedAt =
        patch.removedAt === undefined ? (current.removedAt ?? null) : patch.removedAt;
      db.prepare(
        `UPDATE projects SET path = ?, name = ?, base_branch = ?, last_used_at = ?, removed_at = ?
         WHERE id = ?`,
      ).run(
        patch.path ?? current.path,
        patch.name ?? current.name,
        patch.baseBranch ?? current.baseBranch,
        patch.lastUsedAt ?? current.lastUsedAt,
        removedAt,
        id,
      );
      return getProject(id);
    });

  const projectSettings = (id: ProjectId): ProjectSettingsView | undefined => {
    const record = getProject(id);
    if (record === undefined) return undefined;
    const row = db.prepare("SELECT settings FROM projects WHERE id = ?").get(id);
    return ProjectSettingsViewSchema.parse({
      harness: defaultHarness,
      ...SettingsRowSchema.parse(row).settings,
      name: record.name,
      baseBranch: record.baseBranch,
    });
  };

  const globalSettings = (): GlobalSettingsView => {
    const row = db.prepare("SELECT settings FROM global_settings WHERE id = 1").get();
    return GlobalSettingsViewSchema.parse({
      harness: defaultHarness,
      ...(row === undefined ? {} : SettingsRowSchema.parse(row).settings),
    });
  };

  const harnessSettings = (harness: HarnessId): HarnessSettings => {
    const row = db.prepare("SELECT settings FROM harness_settings WHERE harness = ?").get(harness);
    return HarnessSettingsSchema.parse(
      row === undefined ? {} : SettingsRowSchema.parse(row).settings,
    );
  };

  const changeHarness = (
    harness: HarnessId,
    change: (current: HarnessSettings) => HarnessSettings,
  ): void =>
    store.transaction(() => {
      const next = HarnessSettingsSchema.parse(change(harnessSettings(harness)));
      db.prepare(
        `INSERT INTO harness_settings (harness, settings) VALUES (?, ?)
         ON CONFLICT (harness) DO UPDATE SET settings = excluded.settings`,
      ).run(harness, JSON.stringify(next));
    });

  return {
    transaction: (fn) => store.transaction(() => fn()),
    listProjects: () =>
      db
        .prepare(
          `SELECT ${PROJECT_COLUMNS} FROM projects WHERE removed_at IS NULL
           ORDER BY last_used_at DESC, created_at DESC, id`,
        )
        .all()
        .map((row) => ProjectRowSchema.parse(row)),
    getProject,
    projectAt,
    switchesAt(folder) {
      const found = projectAt(folder) ?? projectAt(repoOfWorktree(folder) ?? folder);
      const global = globalSettings();
      const own = found === undefined ? undefined : projectSettings(found.id);
      return {
        skills: { ...global.skills, ...own?.skills },
        extensions: { ...global.extensions, ...own?.extensions },
      };
    },
    insertProject(added) {
      db.prepare(
        `INSERT INTO projects (${PROJECT_COLUMNS}, settings) VALUES (?, ?, ?, ?, ?, ?, ?, '{}')`,
      ).run(
        added.id,
        added.path,
        added.name,
        added.baseBranch,
        added.createdAt,
        added.lastUsedAt,
        added.removedAt ?? null,
      );
      return added;
    },
    updateProject,
    projectSettings,
    putProjectSettings: ({ id, settings }) =>
      store.transaction(() => {
        const record = getProject(id);
        if (record === undefined || record.removedAt !== undefined) return undefined;
        const { name, baseBranch, ...own } = ProjectSettingsViewSchema.parse(settings);
        updateProject({ id, patch: { name, baseBranch } });
        db.prepare("UPDATE projects SET settings = ? WHERE id = ?").run(JSON.stringify(own), id);
        return projectSettings(id);
      }),
    globalSettings,
    putGlobalSettings(settings) {
      const checked = GlobalSettingsViewSchema.parse(settings);
      db.prepare(
        `INSERT INTO global_settings (id, settings) VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET settings = excluded.settings`,
      ).run(JSON.stringify(checked));
      return globalSettings();
    },
    harnessSettings,
    putSmallModel: ({ harness, smallModel }) =>
      changeHarness(harness, (current) => ({ ...current, smallModel: smallModel ?? undefined })),
    putDenyList: ({ harness, hostClass, entries }) =>
      changeHarness(harness, (current) => ({
        ...current,
        denyLists: { ...current.denyLists, [hostClass]: entries },
      })),
  };
}
