import {
  AddProjectRequestSchema,
  GitInitRequestSchema,
  PutGlobalSettingsRequestSchema,
  PutProjectSettingsRequestSchema,
  RemoveProjectRequestSchema,
  StopAllProjectRequestSchema,
  type ApiError,
  type BrowseFsResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { ExtensionView } from "@pi-canopy/shared/extensions/extension-view";
import type { FsEntry } from "@pi-canopy/shared/projects/fs-entry";
import type { LiveThreadRef, Project, ProjectView } from "@pi-canopy/shared/projects/project";
import {
  GlobalSettingsSchema,
  isExtensionEnabled,
  isSkillEnabled,
  ProjectSettingsSchema,
  type GlobalSettings,
  type ProjectSettings,
} from "@pi-canopy/shared/projects/settings";
import type { DuplicateSkill, SkillView } from "@pi-canopy/shared/skills/skill-view";
import { http, HttpResponse, type AnyHandler } from "msw";

/** One mock folder: whether it holds a git repo, and its current branch when it does. */
export interface MockFolder {
  isGit: boolean;
  branch?: string;
}

/**
 * The mock server's projects, settings and filesystem (loop factory FR-P1–P10). `createMockApi`
 * holds one of these; `projects-mock.ts` lists and patches the same `projects`.
 */
export interface SettingsMockState {
  /** Every project, removed ones too. `needsYou` is filled in per response by the list. */
  projects: ProjectView[];
  projectSettings: Map<string, ProjectSettings>;
  global: GlobalSettings;
  /** Absolute folder paths under the browse roots. Parents are implied by the paths. */
  folders: Map<string, MockFolder>;
  /** Threads that block Remove, per project id (FR-P6). */
  liveThreads: Map<string, LiveThreadRef[]>;
  /** Detected skills (FR-S1). `enabled` is worked out per project from the settings. */
  skills: Omit<SkillView, "enabled">[];
  /** Ignored same-name skills (FR-S1). */
  duplicates: DuplicateSkill[];
  /** Detected extensions (FR-E1). `enabled` is worked out per project from the settings. */
  extensions: Omit<ExtensionView, "enabled">[];
}

const HOME = "/Users/dev";

/**
 * Two projects; the first has a running build and a queued one, so Remove is refused until Stop
 * all. The home folder holds repos, a plain folder with a repo inside, and an empty folder.
 */
export function createSettingsMockState(now: number = Date.now()): SettingsMockState {
  const records: Project[] = [
    {
      id: "proj-canopy",
      path: `${HOME}/code/pi-canopy`,
      name: "pi-canopy",
      baseBranch: "main",
      createdAt: now - 86_400_000 * 30,
      lastUsedAt: now - 60_000,
    },
    {
      id: "proj-shop",
      path: `${HOME}/code/shop`,
      name: "shop",
      baseBranch: "develop",
      createdAt: now - 86_400_000 * 7,
      lastUsedAt: now - 3_600_000,
    },
  ];
  const projectSettings = new Map<string, ProjectSettings>(
    records.map((project) => [
      project.id,
      ProjectSettingsSchema.parse({ name: project.name, baseBranch: project.baseBranch }),
    ]),
  );
  const folders = new Map<string, MockFolder>([
    [`${HOME}/code`, { isGit: false }],
    [`${HOME}/code/pi-canopy`, { isGit: true, branch: "main" }],
    [`${HOME}/code/shop`, { isGit: true, branch: "develop" }],
    [`${HOME}/code/blog`, { isGit: true, branch: "main" }],
    [`${HOME}/code/notes`, { isGit: false }],
    [`${HOME}/code/notes/drafts`, { isGit: false }],
    [`${HOME}/code/empty-idea`, { isGit: false }],
    [`${HOME}/code/clients`, { isGit: false }],
    [`${HOME}/code/clients/acme-dashboard`, { isGit: true, branch: "trunk" }],
    [`${HOME}/Documents`, { isGit: false }],
  ]);
  const liveThreads = new Map<string, LiveThreadRef[]>([
    [
      "proj-canopy",
      [
        { id: "t-build-1", rootId: "r-1", title: "Add rate limiting to sync", reason: "running" },
        { id: "t-build-2", rootId: "r-1", title: "Retry failed uploads", reason: "queued" },
      ],
    ],
  ]);
  return {
    projects: records.map((project) => projectView(folders, project)),
    projectSettings,
    global: GlobalSettingsSchema.parse({}),
    folders,
    liveThreads,
    ...createSkillsAndExtensions(),
  };
}

const AGENT = `${HOME}/.pi/agent`;
const REPO = `${HOME}/code/pi-canopy`;

/** Three global skills, a project one, a missing one and a duplicate; four extensions, one per level. */
function createSkillsAndExtensions(): Pick<
  SettingsMockState,
  "skills" | "duplicates" | "extensions"
> {
  return {
    skills: [
      {
        name: "tdd",
        description: "Fix a bug test-first: write a failing regression test, then the fix.",
        path: `${AGENT}/skills/tdd/SKILL.md`,
        scope: "global",
        missing: false,
      },
      {
        name: "design",
        description: "Design engineering for web UI: motion, polish, accessibility and layout.",
        path: `${AGENT}/skills/design/SKILL.md`,
        scope: "global",
        missing: false,
      },
      {
        name: "systematic-debugging",
        description: "Find the root cause of a bug before changing any code.",
        path: `${AGENT}/skills/systematic-debugging/SKILL.md`,
        scope: "global",
        missing: false,
      },
      {
        name: "pi-durable",
        description: "Verified facts and gotchas for Pi Durable as this repo uses it.",
        path: `${REPO}/.agents/skills/pi-durable/SKILL.md`,
        scope: "project",
        missing: false,
      },
      {
        name: "release-notes",
        description: "Draft release notes from the merged pull requests.",
        path: `${AGENT}/skills/release-notes/SKILL.md`,
        scope: "global",
        missing: true,
      },
    ],
    duplicates: [
      {
        name: "tdd",
        path: `${HOME}/.agents/skills/tdd/SKILL.md`,
        scope: "global",
        keptPath: `${AGENT}/skills/tdd/SKILL.md`,
      },
    ],
    extensions: [
      {
        id: "guard",
        path: `${AGENT}/extensions/guard.ts`,
        source: "global",
        level: "supported",
        skipped: [],
      },
      {
        id: "condensed-milk",
        path: `${HOME}/.npm/pi-packages/condensed-milk/index.ts`,
        source: "package",
        level: "partial",
        skipped: ["registerCommand", "registerShortcut"],
      },
      {
        id: "status-line",
        path: `${REPO}/.pi/extensions/status-line.ts`,
        source: "project",
        level: "unsupported",
        skipped: ["ui.setStatus", "ui.setWidget", "registerCommand"],
      },
      {
        id: "todo",
        path: `${AGENT}/extensions/todo/index.ts`,
        source: "global",
        level: "unknown",
        skipped: [],
      },
    ],
  };
}

function apiError(
  status: number,
  code: ApiError["error"]["code"],
  message: string,
  liveThreads?: LiveThreadRef[],
) {
  return HttpResponse.json(
    { error: { code, message, ...(liveThreads ? { liveThreads } : {}) } } satisfies ApiError,
    { status },
  );
}

function browseRoots(state: SettingsMockState): string[] {
  return state.global.browseRoots ?? [HOME];
}

function underRoots(state: SettingsMockState, path: string): boolean {
  return browseRoots(state).some((root) => path === root || path.startsWith(`${root}/`));
}

function parentOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function trimSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function folderExists(state: SettingsMockState, path: string): boolean {
  return browseRoots(state).includes(path) || state.folders.has(path);
}

function entry(state: SettingsMockState, path: string): FsEntry {
  return { name: baseName(path) || path, path, isGit: state.folders.get(path)?.isGit ?? false };
}

function childEntries(state: SettingsMockState, path: string): FsEntry[] {
  return [...state.folders.keys()]
    .filter((folder) => parentOf(folder) === path)
    .map((folder) => entry(state, folder))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

function projectView(folders: Map<string, MockFolder>, project: Project): ProjectView {
  const folder = folders.get(project.path);
  const pathMissing = folder?.isGit !== true;
  return {
    ...project,
    branch: pathMissing ? null : (folder.branch ?? null),
    shortSha: pathMissing ? null : "3f9c2ab",
    needsYou: 0,
    pathMissing,
  };
}

function liveProjects(state: SettingsMockState): ProjectView[] {
  return state.projects.filter((project) => project.removedAt === undefined);
}

function findProject(state: SettingsMockState, id: string): ProjectView | undefined {
  return state.projects.find((project) => project.id === id && project.removedAt === undefined);
}

/**
 * Add, remove and stop-all projects, project and global settings, and the folder browser, over
 * `state`. `GET /api/projects`, `PATCH /api/projects/:id` and `GET /api/status` live in
 * `projects-mock.ts` over the same state. Tests read `state` to see what the UI wrote.
 */
export function settingsHandlers(state: SettingsMockState): AnyHandler[] {
  return [
    http.post("/api/projects", async ({ request }) => {
      const body = AddProjectRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const path = trimSlash(body.data.path);
      if (!underRoots(state, path)) {
        return apiError(403, "invalid", `${path} is outside the browse roots.`);
      }
      const folder = state.folders.get(path);
      if (folder === undefined) return apiError(400, "repo_invalid", `${path} does not exist.`);
      if (!folder.isGit) return apiError(400, "repo_invalid", `${path} is not a git repository.`);
      const owner = liveProjects(state).find(
        (project) => path === project.path || path.startsWith(`${project.path}/`),
      );
      if (owner !== undefined && owner.path !== path) {
        return apiError(409, "conflict", `${path} is inside the project ${owner.name}.`);
      }
      if (owner !== undefined) {
        return apiError(409, "conflict", `${path} is already the project ${owner.name}.`);
      }
      const removed = state.projects.find((project) => project.path === path);
      const now = Date.now();
      if (removed !== undefined) {
        delete removed.removedAt;
        removed.lastUsedAt = now;
        return HttpResponse.json({ project: removed }, { status: 201 });
      }
      const project = projectView(state.folders, {
        id: `proj-${crypto.randomUUID().slice(0, 8)}`,
        path,
        name: body.data.name ?? baseName(path),
        baseBranch: body.data.baseBranch ?? folder.branch ?? "main",
        createdAt: now,
        lastUsedAt: now,
      });
      state.projects.push(project);
      state.projectSettings.set(
        project.id,
        ProjectSettingsSchema.parse({ name: project.name, baseBranch: project.baseBranch }),
      );
      return HttpResponse.json({ project }, { status: 201 });
    }),

    http.delete("/api/projects/:id", async ({ params, request }) => {
      const project = findProject(state, String(params.id));
      if (project === undefined) return apiError(404, "not_found", "No such project.");
      const body = RemoveProjectRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const live = state.liveThreads.get(project.id) ?? [];
      if (live.length > 0) {
        return apiError(
          409,
          "project_busy",
          `${project.name} has live work. Stop it before you remove the project.`,
          live,
        );
      }
      project.removedAt = Date.now();
      return HttpResponse.json({ ok: true });
    }),

    http.post("/api/projects/:id/stop-all", async ({ params, request }) => {
      const project = findProject(state, String(params.id));
      if (project === undefined) return apiError(404, "not_found", "No such project.");
      const body = StopAllProjectRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const live = state.liveThreads.get(project.id) ?? [];
      state.liveThreads.delete(project.id);
      return HttpResponse.json({
        ok: true,
        aborted: live.filter((thread) => thread.reason !== "queued").map((thread) => thread.id),
        dequeued: live.filter((thread) => thread.reason === "queued").map((thread) => thread.id),
      });
    }),

    http.get("/api/projects/:id/settings", ({ params }) => {
      const project = findProject(state, String(params.id));
      const settings = project && state.projectSettings.get(project.id);
      if (settings === undefined) return apiError(404, "not_found", "No such project.");
      return HttpResponse.json({ settings });
    }),

    http.put("/api/projects/:id/settings", async ({ params, request }) => {
      const project = findProject(state, String(params.id));
      if (project === undefined) return apiError(404, "not_found", "No such project.");
      const body = PutProjectSettingsRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const { settings } = body.data;
      if (settings.buildLimit !== undefined && settings.buildLimit > state.global.buildCap) {
        return apiError(
          400,
          "bad_request",
          `Build limit ${settings.buildLimit} is above the global build cap (${state.global.buildCap}).`,
        );
      }
      const branch = state.folders.get(project.path)?.branch;
      if (settings.baseBranch !== project.baseBranch && settings.baseBranch !== branch) {
        return apiError(400, "bad_request", `Branch ${settings.baseBranch} does not exist.`);
      }
      project.name = settings.name;
      project.baseBranch = settings.baseBranch;
      state.projectSettings.set(project.id, settings);
      return HttpResponse.json({ settings });
    }),

    http.get("/api/projects/:id/skills", ({ params }) => {
      const project = findProject(state, String(params.id));
      if (project === undefined) return apiError(404, "not_found", "No such project.");
      const settings = state.projectSettings.get(project.id);
      const skills: SkillView[] = state.skills.map((skill) => ({
        ...skill,
        enabled: isSkillEnabled({ name: skill.name, global: state.global, project: settings }),
      }));
      return HttpResponse.json({ skills, duplicates: state.duplicates });
    }),

    http.get("/api/projects/:id/extensions", ({ params }) => {
      const project = findProject(state, String(params.id));
      if (project === undefined) return apiError(404, "not_found", "No such project.");
      const settings = state.projectSettings.get(project.id);
      const extensions: ExtensionView[] = state.extensions.map((extension) => ({
        ...extension,
        enabled: isExtensionEnabled({
          name: extension.id,
          global: state.global,
          project: settings,
        }),
      }));
      return HttpResponse.json({ extensions });
    }),

    http.get("/api/settings", () => HttpResponse.json({ settings: state.global })),

    http.put("/api/settings", async ({ request }) => {
      const body = PutGlobalSettingsRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      state.global = body.data.settings;
      return HttpResponse.json({ settings: state.global });
    }),

    http.get("/api/fs/browse", ({ request }) => {
      const raw = new URL(request.url).searchParams.get("path");
      if (raw === null) {
        const response: BrowseFsResponse = {
          path: null,
          parent: null,
          entries: browseRoots(state).map((root) => entry(state, root)),
        };
        return HttpResponse.json(response);
      }
      const path = trimSlash(raw);
      if (!underRoots(state, path)) {
        return apiError(403, "invalid", `${path} is outside the browse roots.`);
      }
      if (!folderExists(state, path)) return apiError(404, "not_found", `${path} does not exist.`);
      const parent = parentOf(path);
      const response: BrowseFsResponse = {
        path,
        parent: browseRoots(state).includes(path) || !underRoots(state, parent) ? null : parent,
        entries: childEntries(state, path),
      };
      return HttpResponse.json(response);
    }),

    http.post("/api/fs/git-init", async ({ request }) => {
      const body = GitInitRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const path = trimSlash(body.data.path);
      if (!underRoots(state, path)) {
        return apiError(403, "invalid", `${path} is outside the browse roots.`);
      }
      if (state.folders.get(path)?.isGit === true) {
        return apiError(409, "conflict", `${path} is already a git repository.`);
      }
      if (childEntries(state, path).length > 0) {
        return apiError(409, "conflict", `${path} is not empty.`);
      }
      if (!folderExists(state, parentOf(path))) {
        return apiError(404, "not_found", `${parentOf(path)} does not exist.`);
      }
      state.folders.set(path, { isGit: true, branch: "main" });
      return HttpResponse.json({ entry: entry(state, path) });
    }),
  ];
}
