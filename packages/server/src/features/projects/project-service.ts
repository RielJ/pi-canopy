/**
 * The project registry and settings (loop factory FR-P1, FR-P2, FR-P7, FR-P8, FR-P9). Records live
 * in the `canopy.projects` singleton; settings files live under `<configDir>/projects/<id>.json`
 * and `config.json` `settings`. Writes go through one in-process queue: this process is the only
 * writer of its harness.sqlite and config files.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import type { AddProjectRequest, UpdateProjectRequest } from "@pi-canopy/shared/api/endpoints";
import type { Project, ProjectView } from "@pi-canopy/shared/projects/project";
import {
  effectiveBuildLimit,
  effectiveDefaultModel,
  type GlobalSettings,
  isExtensionEnabled,
  isSkillEnabled,
  MAX_RUN_COMMANDS,
  type ProjectSettings,
  ProjectSettingsSchema,
  type RunCommand,
  withRunCommand,
} from "@pi-canopy/shared/projects/settings";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { Logger } from "pino";
import writeFileAtomic from "write-file-atomic";
import { readGlobalSettings, type ServerPaths, writeGlobalSettings } from "@/app/config";
import { migrateExtensionSwitches } from "@/features/extensions/package-id";
import { readHead, resolveRepo } from "@/features/threads/repo";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { isInside } from "./fs-browse";
import { type LegacyRoot, legacyRootAssignments } from "./legacy-roots";
import { type ProjectsDoc, ProjectsDocs } from "./project-docs";

/** Project settings merged over the global ones (FR-P8, FR-S2, FR-E2, FR-Q2). */
export type EffectiveSettings = {
  readonly global: GlobalSettings;
  readonly project: ProjectSettings;
  readonly buildLimit: number;
  readonly defaultModel: ModelRef | null;
  readonly defaultMode: ThreadMode;
  readonly driverWaveCap: number;
  isSkillEnabled(name: string): boolean;
  isExtensionEnabled(id: string): boolean;
};

export type ProjectResult =
  | { readonly kind: "ok"; readonly project: Project }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "repo_invalid"; readonly message: string }
  | { readonly kind: "conflict"; readonly message: string }
  | { readonly kind: "bad_request"; readonly message: string };

export type ProjectListener = (projectId: string) => void;

export type ProjectService = {
  ready(): Promise<void>;
  /** Live or removed. */
  get(id: string): Project | undefined;
  /** Live projects (no `removedAt`), in creation order. */
  list(): readonly Project[];
  /** The project a root belongs to; undefined for a pre-LF root with no `projectId`. */
  forRoot(rootId: string): Project | undefined;
  /** The live project whose path is `repoPath` (after realpath). */
  forPath(repoPath: string): Promise<Project | undefined>;
  settings(id: string): Promise<EffectiveSettings | undefined>;
  projectSettings(id: string): Promise<ProjectSettings | undefined>;
  putProjectSettings(id: string, settings: ProjectSettings): Promise<ProjectResult>;
  /**
   * Add `argv` to the project's `runCommands` (an approval card's "Always allow"), read and written
   * in one step so two cards answered at once both land. Already there: nothing changes.
   */
  addRunCommand(id: string, argv: RunCommand): Promise<ProjectResult>;
  globalSettings(): Promise<GlobalSettings>;
  putGlobalSettings(settings: GlobalSettings): Promise<GlobalSettings>;
  add(input: AddProjectRequest): Promise<ProjectResult>;
  update(id: string, input: UpdateProjectRequest): Promise<ProjectResult>;
  /**
   * Set or clear `removedAt` (FR-P6, FR-P7). Removing tombstones every live thread of the project's
   * roots in the same commit; restoring clears exactly those tombstones. The caller checks for live
   * work first. Worktrees and branches stay.
   */
  setRemoved(id: string, removed: boolean): Promise<ProjectResult>;
  /** Whether the project's folder is gone (§8). Checked on each call. */
  pathMissing(id: string): Promise<boolean>;
  view(project: Project, needsYou: number): Promise<ProjectView>;
  /** Called after every record or settings change with the project id. */
  subscribe(listener: ProjectListener): () => void;
  /**
   * F28: give each head without `projectId` the live project that contains its repo path (longest
   * path wins). Idempotent. Logs one line with the count and returns it. `add` runs it too.
   */
  assignLegacyRoots(): Promise<number>;
};

/** Canopy worktrees are never projects (FR-P2). */
function isCanopyWorktree(path: string, dataDir: string): boolean {
  return (
    path.includes(`${sep}.pi${sep}git-worktrees${sep}`) ||
    isInside(path, join(resolve(dataDir), "worktrees"))
  );
}

export function createProjectService({
  harness,
  context,
  paths,
  rootProject,
  projectThreads = () => [],
  heads = () => [],
  afterChange = () => Promise.resolve(),
  log,
  now = Date.now,
}: {
  harness: Harness;
  context: Context;
  paths: Pick<ServerPaths, "configJson" | "configDir" | "projectSettingsDir" | "dataDir">;
  /** The `projectId` on a root's thread row (FR-P3); wired by the threads feature. */
  rootProject: (rootId: string) => string | undefined;
  /** Every thread of the project's roots with its current row, tombstoned ones included. */
  projectThreads?: (
    projectId: string,
  ) => readonly { readonly id: string; readonly doc: ThreadDoc }[];
  /** Every head (root thread) with its current row, tombstoned ones included (F28). */
  heads?: () => readonly { readonly id: string; readonly doc: ThreadDoc }[];
  /**
   * Awaited after every record or settings write and before `subscribe` listeners and the write's
   * caller see it: the settings snapshot reloads here (write-through, F53). Must not reject.
   */
  afterChange?: () => Promise<void>;
  log?: Logger;
  now?: () => number;
}): ProjectService {
  const projects = new Map<string, Project>();
  const listeners = new Set<ProjectListener>();
  let loaded: Promise<void> | undefined;

  function ready(): Promise<void> {
    loaded ??= harness.snapshot(ProjectsDocs, context).then((doc) => {
      for (const project of doc?.projects ?? []) projects.set(project.id, project);
    });
    return loaded;
  }

  let queue: Promise<unknown> = Promise.resolve();
  function exclusive<R>(run: () => Promise<R>): Promise<R> {
    const next = queue.then(async () => {
      await ready();
      return run();
    });
    queue = next.catch(() => undefined);
    return next;
  }

  function emit(id: string): void {
    for (const listener of listeners) listener(id);
  }

  async function save(
    project: Project,
    requestId?: string,
    within?: (tx: Tx, doc: ProjectsDoc) => Promise<void>,
  ): Promise<Project> {
    await harness.commit(async (tx) => {
      const doc = await tx.doc(ProjectsDocs);
      const at = doc.projects.findIndex((p) => p.id === project.id);
      if (at === -1) doc.projects.push(project);
      else doc.projects[at] = project;
      if (requestId !== undefined) doc.addRequests[requestId] = project.id;
      await within?.(tx, doc);
    }, context);
    projects.set(project.id, project);
    await afterChange();
    emit(project.id);
    return project;
  }

  /** FR-P7 Remove: tombstone every live thread of the project and record which ones. */
  function tombstone(projectId: string, at: number) {
    return async (tx: Tx, doc: ProjectsDoc): Promise<void> => {
      const ids: string[] = [];
      for (const thread of projectThreads(projectId)) {
        const row = await tx.doc(ThreadDocs, thread.id, thread.doc);
        if (row.deletedAt !== undefined) continue;
        row.deletedAt = at;
        ids.push(thread.id);
      }
      const tombstones = (doc.tombstones ??= {});
      tombstones[projectId] = [...(tombstones[projectId] ?? []), ...ids];
    };
  }

  /** FR-P7 restore: clear the tombstones Remove wrote, and only those. */
  function untombstone(projectId: string) {
    return async (tx: Tx, doc: ProjectsDoc): Promise<void> => {
      const ids = new Set(doc.tombstones?.[projectId] ?? []);
      for (const thread of projectThreads(projectId)) {
        if (!ids.has(thread.id)) continue;
        const row = await tx.doc(ThreadDocs, thread.id, thread.doc);
        delete row.deletedAt;
      }
      if (doc.tombstones !== undefined) delete doc.tombstones[projectId];
    };
  }

  const settingsFile = (id: string): string => join(paths.projectSettingsDir, `${id}.json`);

  /** The settings file, or defaults from the record when it is absent or bad (reported in the log). */
  async function readProjectSettings(project: Project): Promise<ProjectSettings> {
    const defaults = ProjectSettingsSchema.parse({
      name: project.name,
      baseBranch: project.baseBranch,
    });
    let text: string;
    try {
      text = await readFile(settingsFile(project.id), "utf8");
    } catch {
      return defaults;
    }
    try {
      const parsed = ProjectSettingsSchema.safeParse(JSON.parse(text));
      if (parsed.success)
        return {
          ...parsed.data,
          name: project.name,
          baseBranch: project.baseBranch,
          // install §9: `package:<source>` switches are `package:user:<source>` now.
          extensions: migrateExtensionSwitches(parsed.data.extensions),
        };
      log?.warn(
        { projectId: project.id, issues: parsed.error.issues },
        "bad project settings file",
      );
    } catch {
      log?.warn({ projectId: project.id }, "project settings file is not JSON");
    }
    return defaults;
  }

  async function writeProjectSettings(id: string, settings: ProjectSettings): Promise<void> {
    await mkdir(paths.projectSettingsDir, { recursive: true, mode: 0o700 });
    const checked = ProjectSettingsSchema.parse(settings);
    await writeFileAtomic(settingsFile(id), `${JSON.stringify(checked, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  async function globalSettings(): Promise<GlobalSettings> {
    const read = await readGlobalSettings({ paths });
    if (read.kind === "invalid") log?.warn({ message: read.message }, "bad global settings");
    return {
      ...read.settings,
      extensions: migrateExtensionSwitches(read.settings.extensions),
    };
  }

  async function addOnce(input: AddProjectRequest): Promise<ProjectResult> {
    const doc = await harness.snapshot(ProjectsDocs, context);
    const earlier = doc?.addRequests[input.requestId];
    const replayed = earlier === undefined ? undefined : projects.get(earlier);
    if (replayed !== undefined) return { kind: "ok", project: replayed };

    let path: string;
    try {
      path = await realpath(resolve(input.path));
    } catch {
      return { kind: "repo_invalid", message: `${input.path} does not exist` };
    }
    if (isCanopyWorktree(path, paths.dataDir)) {
      return { kind: "conflict", message: `${path} is a canopy worktree` };
    }
    const check = await resolveRepo({ repoPath: path, baseBranch: input.baseBranch });
    if (check.kind === "invalid") return { kind: "repo_invalid", message: check.message };

    const all = [...projects.values()];
    for (const other of all) {
      if (other.removedAt !== undefined) continue;
      if (other.path === path) {
        return { kind: "conflict", message: `${path} is already project ${other.name}` };
      }
      if (isInside(path, other.path) || isInside(other.path, path)) {
        return { kind: "conflict", message: `${path} overlaps project ${other.name}` };
      }
    }
    // FR-P7: a removed project's path restores it with its old id and settings.
    const removed = all.find((p) => p.path === path && p.removedAt !== undefined);
    if (removed !== undefined) {
      const { removedAt: _removedAt, ...rest } = removed;
      const restored = { ...rest, lastUsedAt: now() };
      return {
        kind: "ok",
        project: await save(restored, input.requestId, untombstone(removed.id)),
      };
    }
    const at = now();
    const project: Project = {
      id: randomUUID(),
      path,
      name: input.name ?? basename(path),
      baseBranch: check.repo.baseBranch,
      createdAt: at,
      lastUsedAt: at,
    };
    await writeProjectSettings(project.id, ProjectSettingsSchema.parse(project));
    return { kind: "ok", project: await save(project, input.requestId) };
  }

  /** F28, inside `exclusive`: assign every legacy head some live project contains. */
  async function assignLegacy(): Promise<number> {
    const legacy = heads().filter(
      (head) => head.doc.projectId === undefined && head.doc.repo !== undefined,
    );
    const live = [...projects.values()].filter((p) => p.removedAt === undefined);
    if (legacy.length === 0 || live.length === 0) return 0;
    const rows = new Map(legacy.map((head) => [head.id, head.doc]));
    const roots: LegacyRoot[] = await Promise.all(
      legacy.map(async (head) => {
        const path = resolve(head.doc.repo?.path ?? "");
        return { id: head.id, repoPath: await realpath(path).catch(() => path) };
      }),
    );
    const assignments = legacyRootAssignments({ roots, projects: live });
    if (assignments.size === 0) return 0;
    let assigned = 0;
    await harness.commit(async (tx) => {
      assigned = 0;
      for (const [rootId, projectId] of assignments) {
        const seed = rows.get(rootId);
        if (seed === undefined) continue;
        const row = await tx.doc(ThreadDocs, rootId, seed);
        if (row.projectId !== undefined) continue;
        row.projectId = projectId;
        assigned += 1;
      }
    }, context);
    return assigned;
  }

  async function assignLegacyLogged(): Promise<number> {
    const assigned = await assignLegacy();
    log?.info({ assigned }, "assigned legacy roots");
    return assigned;
  }

  const notFound = (id: string): ProjectResult => ({
    kind: "not_found",
    message: `No project ${id}`,
  });

  return {
    ready,
    get: (id) => projects.get(id),
    list: () => [...projects.values()].filter((p) => p.removedAt === undefined),
    forRoot(rootId) {
      const id = rootProject(rootId);
      return id === undefined ? undefined : projects.get(id);
    },
    async forPath(repoPath) {
      await ready();
      const path = await realpath(resolve(repoPath)).catch(() => resolve(repoPath));
      return [...projects.values()].find((p) => p.removedAt === undefined && p.path === path);
    },
    async settings(id) {
      await ready();
      const project = projects.get(id);
      if (project === undefined) return undefined;
      const [global, own] = await Promise.all([globalSettings(), readProjectSettings(project)]);
      return {
        global,
        project: own,
        buildLimit: effectiveBuildLimit({ global, project: own }),
        defaultModel: effectiveDefaultModel({ global, project: own }),
        defaultMode: own.defaultMode ?? global.defaultMode,
        driverWaveCap: own.driverWaveCap,
        isSkillEnabled: (name) => isSkillEnabled({ name, global, project: own }),
        isExtensionEnabled: (name) => isExtensionEnabled({ name, global, project: own }),
      };
    },
    async projectSettings(id) {
      await ready();
      const project = projects.get(id);
      return project === undefined ? undefined : readProjectSettings(project);
    },
    putProjectSettings: (id, settings) =>
      exclusive(async () => {
        const project = projects.get(id);
        if (project === undefined || project.removedAt !== undefined) return notFound(id);
        await writeProjectSettings(id, settings);
        const next = { ...project, name: settings.name, baseBranch: settings.baseBranch };
        return { kind: "ok", project: await save(next) };
      }),
    addRunCommand: (id, argv) =>
      exclusive(async (): Promise<ProjectResult> => {
        const project = projects.get(id);
        if (project === undefined || project.removedAt !== undefined) return notFound(id);
        const current = await readProjectSettings(project);
        const runCommands = withRunCommand(current.runCommands, argv);
        if (runCommands.length === current.runCommands.length) return { kind: "ok", project };
        if (runCommands.length > MAX_RUN_COMMANDS) {
          return {
            kind: "bad_request",
            message: `This project already allows ${MAX_RUN_COMMANDS} commands. Remove some in Settings first.`,
          };
        }
        await writeProjectSettings(id, { ...current, runCommands });
        return { kind: "ok", project: await save(project) };
      }),
    globalSettings,
    putGlobalSettings: (settings) =>
      exclusive(async () => {
        const saved = await writeGlobalSettings({ paths, settings });
        await afterChange();
        for (const id of projects.keys()) emit(id);
        return saved;
      }),
    add: (input) =>
      exclusive(async () => {
        const result = await addOnce(input);
        if (result.kind !== "ok") return result;
        // F28: the new project may contain roots from before projects existed.
        await assignLegacy().then(
          (assigned) => {
            if (assigned > 0) log?.info({ assigned }, "assigned legacy roots");
          },
          (error: unknown) => log?.warn({ err: error }, "could not assign legacy roots"),
        );
        return result;
      }),
    update: (id, input) =>
      exclusive(async () => {
        const project = projects.get(id);
        if (project === undefined || project.removedAt !== undefined) return notFound(id);
        const next: Project = {
          ...project,
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.baseBranch === undefined ? {} : { baseBranch: input.baseBranch }),
          ...(input.touch === true ? { lastUsedAt: now() } : {}),
        };
        if (input.name !== undefined || input.baseBranch !== undefined) {
          const own = await readProjectSettings(project);
          await writeProjectSettings(id, { ...own, name: next.name, baseBranch: next.baseBranch });
        }
        return { kind: "ok", project: await save(next) };
      }),
    setRemoved: (id, removed) =>
      exclusive(async () => {
        const project = projects.get(id);
        if (project === undefined) return notFound(id);
        const { removedAt: _removedAt, ...rest } = project;
        if (!removed) return { kind: "ok", project: await save(rest, undefined, untombstone(id)) };
        if (project.removedAt !== undefined) return { kind: "ok", project };
        const at = now();
        const next = { ...rest, removedAt: at };
        return { kind: "ok", project: await save(next, undefined, tombstone(id, at)) };
      }),
    async pathMissing(id) {
      const project = projects.get(id);
      if (project === undefined) return true;
      return stat(project.path).then(
        (s) => !s.isDirectory(),
        () => true,
      );
    },
    async view(project, needsYou) {
      const missing = await stat(project.path).then(
        (s) => !s.isDirectory(),
        () => true,
      );
      const head = missing ? { branch: null, shortSha: null } : await readHead(project.path);
      return { ...project, ...head, needsYou, pathMissing: missing };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    assignLegacyRoots: () => exclusive(assignLegacyLogged),
  };
}
