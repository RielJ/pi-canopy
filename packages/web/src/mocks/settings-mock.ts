import type {
  ExtensionView,
  ProjectFit,
  DuplicateSkill,
  SkillView,
} from "@pi-canopy/shared/installs/skills-extensions";
import fuzzysort from "fuzzysort";
import type { HarnessEntry } from "@pi-canopy/shared/settings/harness-settings";
import {
  GlobalSettingsViewSchema,
  ProjectSettingsViewSchema,
  type GlobalSettingsView,
  type ProjectChecksView,
  type ProjectSettingsView,
  isExtensionEnabled,
  skillMode,
} from "@pi-canopy/shared/settings/project-settings";
import type {
  FsEntry,
  LiveThreadRef,
  Project,
  ProjectView,
} from "@pi-canopy/shared/projects/project";
import { type AnyHandler } from "msw";
import { mockContractRoute, mockError } from "./mock-route";
import type { MockSetup } from "./project-setup-mock";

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
  projectSettings: Map<string, ProjectSettingsView>;
  projectCheckConfigs: Map<string, ProjectChecksView>;
  /** Setup progress by project id; one without an entry finished it (`project-setup-mock.ts`). */
  projectSetups: Map<string, MockSetup>;
  global: GlobalSettingsView;
  harnesses: HarnessEntry[];
  /** Absolute folder paths under the browse roots. Parents are implied by the paths. */
  folders: Map<string, MockFolder>;
  /** Threads that block Remove, per project id (FR-P6). */
  liveThreads: Map<string, LiveThreadRef[]>;
  /** Detected skills (FR-S1). `mode` is worked out per project from the settings. */
  skills: Omit<SkillView, "mode">[];
  /** Ignored same-name skills (FR-S1). */
  duplicates: DuplicateSkill[];
  /** Detected extensions (FR-E1). `enabled` is worked out per project from the settings. */
  extensions: Omit<ExtensionView, "enabled">[];
  /** What does not clearly fit canopy (EX-3). */
  fit: ProjectFit;
}

const HOME = "/Users/dev";

const PI_READY: HarnessEntry = {
  state: "ready",
  settings: {
    harness: "pi",
    installed: true,
    health: { state: "ok", summary: "pi 1.10.0 is ready." },
    smallModel: null,
    panel: {
      release: { source: "installed", version: "1.10.0" },
      testedRange: ">=1.10.0 <1.11.0",
      cacheFix: "hook",
      hosts: [],
      denyLists: { interactive: [], tree: [] },
      defaultDenyLists: { interactive: [], tree: [] },
    },
  },
};

/**
 * Two projects; the first has a running build and a queued one, so Remove is refused until Stop
 * all. The home folder holds repos, a plain folder with a repo inside, and an empty folder.
 */
export function createSettingsMockState(now: number = Date.now()): SettingsMockState {
  const records: Project[] = [
    {
      id: "p-canopy",
      path: `${HOME}/code/pi-canopy`,
      name: "pi-canopy",
      baseBranch: "main",
      createdAt: now - 86_400_000 * 30,
      lastUsedAt: now - 60_000,
    },
    {
      id: "p-ship",
      path: `${HOME}/code/shop`,
      name: "shop",
      baseBranch: "develop",
      createdAt: now - 86_400_000 * 7,
      lastUsedAt: now - 3_600_000,
    },
  ];
  const projectSettings = new Map<string, ProjectSettingsView>(
    records.map((project) => [
      project.id,
      ProjectSettingsViewSchema.parse({
        harness: "pi",
        name: project.name,
        baseBranch: project.baseBranch,
        // The demo's main project can run a preview, so a HEAD shows its Run preview tab.
        previews:
          project.id === "p-canopy" ? [{ name: "web", command: "pnpm dev --port {port}" }] : [],
      }),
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
      "p-canopy",
      [
        { id: "t-build-1", rootId: "r-1", title: "Add rate limiting to sync", reason: "running" },
        { id: "t-build-2", rootId: "r-1", title: "Retry failed uploads", reason: "queued" },
      ],
    ],
  ]);
  return {
    projects: records.map((project) => projectView(folders, project)),
    projectSettings,
    projectCheckConfigs: new Map(records.map((project) => [project.id, {}])),
    projectSetups: new Map(),
    global: GlobalSettingsViewSchema.parse({ harness: "pi" }),
    harnesses: [PI_READY],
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
  "skills" | "duplicates" | "extensions" | "fit"
> {
  return {
    skills: [
      {
        name: "tdd",
        description: "Fix a bug test-first: write a failing regression test, then the fix.",
        path: `${AGENT}/skills/tdd/SKILL.md`,
        scope: "global",
        missing: false,
        installedBy: "local",
      },
      {
        name: "design",
        description: "Design engineering for web UI: motion, polish, accessibility and layout.",
        path: `${AGENT}/skills/design/SKILL.md`,
        scope: "global",
        missing: false,
        installedBy: "local",
      },
      {
        name: "systematic-debugging",
        description: "Find the root cause of a bug before changing any code.",
        path: `${AGENT}/skills/systematic-debugging/SKILL.md`,
        scope: "global",
        missing: false,
        installedBy: "local",
      },
      {
        name: "pi-durable",
        description: "Verified facts and gotchas for Pi Durable as this repo uses it.",
        path: `${REPO}/.agents/skills/pi-durable/SKILL.md`,
        scope: "project",
        missing: false,
        installedBy: "local",
      },
      {
        name: "release-notes",
        description: "Draft release notes from the merged pull requests.",
        path: `${AGENT}/skills/release-notes/SKILL.md`,
        scope: "global",
        missing: true,
        installedBy: "local",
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
        scope: "global",
        installedBy: "local",
        level: "supported",
        skipped: [],
      },
      {
        id: "condensed-milk",
        path: `${HOME}/.npm/pi-packages/condensed-milk/index.ts`,
        source: "package",
        scope: "global",
        installedBy: "local",
        level: "partial",
        skipped: ["registerCommand", "registerShortcut"],
      },
      {
        id: "status-line",
        path: `${REPO}/.pi/extensions/status-line.ts`,
        source: "project",
        scope: "project",
        installedBy: "local",
        level: "unsupported",
        skipped: ["ui.setStatus", "ui.setWidget", "registerCommand"],
      },
      {
        id: "todo",
        path: `${AGENT}/extensions/todo/index.ts`,
        source: "global",
        scope: "global",
        installedBy: "local",
        level: "unknown",
        skipped: [],
      },
    ],
    fit: {
      extensions: {
        "status-line": {
          verdict: "off",
          reason: "Only changes pi's terminal screen, which canopy does not show",
        },
        todo: { verdict: "off", reason: "Adds a tool named todo, which canopy already has" },
        "condensed-milk": { verdict: "unsure", reason: "It names its tools while it runs" },
      },
      skills: {},
    },
  };
}

/** A SKILL.md for a mock skill: its frontmatter, then a short body with a list and some code. */
export function mockSkillMd(skill: Pick<SkillView, "name" | "description">): string {
  return [
    "---",
    `name: ${skill.name}`,
    `description: ${JSON.stringify(skill.description)}`,
    "---",
    "",
    `# ${skill.name}`,
    "",
    skill.description,
    "",
    "## Steps",
    "",
    "1. Read the task and the code it touches.",
    "2. Make the smallest change that works.",
    "3. Run `pnpm test` and check the output.",
    "",
  ].join("\n");
}

const noSuchProject = () =>
  mockError({ status: 404, code: "not_found", message: "No such project." });
const outsideRoots = (path: string) =>
  mockError({ status: 403, code: "invalid", message: `${path} is outside the browse roots` });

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
    mockContractRoute(
      "addProject",
      ({ body }) => {
        const path = trimSlash(body.path);
        if (!underRoots(state, path)) return outsideRoots(path);
        const folder = state.folders.get(path);
        if (folder === undefined) {
          return mockError({
            status: 400,
            code: "repo_invalid",
            message: `${path} does not exist.`,
          });
        }
        if (!folder.isGit) {
          return mockError({
            status: 400,
            code: "repo_invalid",
            message: `${path} is not a git repository.`,
          });
        }
        const owner = liveProjects(state).find(
          (project) => path === project.path || path.startsWith(`${project.path}/`),
        );
        if (owner !== undefined) {
          const message =
            owner.path === path
              ? `${path} is already the project ${owner.name}.`
              : `${path} is inside the project ${owner.name}.`;
          return mockError({ status: 409, code: "conflict", message });
        }
        const removed = state.projects.find((project) => project.path === path);
        const now = Date.now();
        if (removed !== undefined) {
          delete removed.removedAt;
          removed.lastUsedAt = now;
          return { project: removed };
        }
        const project = projectView(state.folders, {
          id: `proj-${crypto.randomUUID().slice(0, 8)}`,
          path,
          name: body.name ?? baseName(path),
          baseBranch: body.baseBranch ?? folder.branch ?? "main",
          createdAt: now,
          lastUsedAt: now,
        });
        state.projects.push(project);
        state.projectSettings.set(
          project.id,
          ProjectSettingsViewSchema.parse({
            harness: "pi",
            name: project.name,
            baseBranch: project.baseBranch,
          }),
        );
        state.projectCheckConfigs.set(project.id, {});
        state.projectSetups.set(project.id, { phase: "setup", steps: {} });
        return { project };
      },
      // The server answers every add, a revived project too, with 201 (`projects/feature.ts`).
      { status: 201 },
    ),

    mockContractRoute("locateProject", ({ params, body }) => {
      const project = findProject(state, params.id);
      if (project === undefined) return noSuchProject();
      const path = trimSlash(body.path);
      const owner = liveProjects(state).find((other) => other !== project && other.path === path);
      if (owner !== undefined) {
        const message = `${path} is already project ${owner.name}`;
        return mockError({ status: 409, code: "conflict", message });
      }
      if (state.folders.get(path)?.isGit !== true) {
        const message = `${path} is not a git repo`;
        return mockError({ status: 400, code: "repo_invalid", message });
      }
      Object.assign(project, projectView(state.folders, { ...project, path }));
      return { project };
    }),

    mockContractRoute("removeProject", ({ params }) => {
      const project = findProject(state, params.id);
      if (project === undefined) return noSuchProject();
      const live = state.liveThreads.get(project.id) ?? [];
      if (live.length > 0) {
        return mockError({
          status: 409,
          code: "project_busy",
          message: `${project.name} has live work. Stop it before you remove the project.`,
          liveThreads: live,
        });
      }
      project.removedAt = Date.now();
      return { ok: true };
    }),

    mockContractRoute("stopAllProject", ({ params }) => {
      const project = findProject(state, params.id);
      if (project === undefined) return noSuchProject();
      const live = state.liveThreads.get(project.id) ?? [];
      state.liveThreads.delete(project.id);
      return {
        ok: true,
        aborted: live.filter((thread) => thread.reason !== "queued").map((thread) => thread.id),
        dequeued: live.filter((thread) => thread.reason === "queued").map((thread) => thread.id),
      };
    }),

    mockContractRoute("getProjectSettings", ({ params }) => {
      const project = findProject(state, params.id);
      const settings = project && state.projectSettings.get(project.id);
      if (settings === undefined) return noSuchProject();
      return { settings };
    }),

    mockContractRoute("putProjectSettings", ({ body, params }) => {
      const project = findProject(state, params.id);
      if (project === undefined) return noSuchProject();
      const { settings } = body;
      const branch = state.folders.get(project.path)?.branch;
      if (settings.baseBranch !== project.baseBranch && settings.baseBranch !== branch) {
        return mockError({
          status: 400,
          code: "bad_request",
          message: `Branch ${settings.baseBranch} does not exist.`,
        });
      }
      project.name = settings.name;
      project.baseBranch = settings.baseBranch;
      state.projectSettings.set(project.id, settings);
      return { settings };
    }),

    mockContractRoute("getProjectChecks", ({ params }) => {
      const config = state.projectCheckConfigs.get(params.id);
      if (config === undefined) return noSuchProject();
      return { available: true, config, errors: [] };
    }),

    mockContractRoute("putProjectChecks", ({ body, params }) => {
      if (!state.projectCheckConfigs.has(params.id)) return noSuchProject();
      state.projectCheckConfigs.set(params.id, body.config);
      return { available: true, config: body.config, errors: [] };
    }),

    mockContractRoute("listSkills", ({ params }) => {
      const project = findProject(state, params.id);
      if (project === undefined) return noSuchProject();
      const settings = state.projectSettings.get(project.id);
      const skills: SkillView[] = state.skills.map((skill) => ({
        ...skill,
        mode: skillMode({ name: skill.name, global: state.global, project: settings }),
      }));
      return { skills, duplicates: state.duplicates };
    }),

    mockContractRoute("readSkillFile", ({ params }) => {
      if (findProject(state, params.id) === undefined) return noSuchProject();
      const skill = state.skills.find(
        (s) => s.scope === params.scope && s.name === params.name && !s.missing,
      );
      if (skill === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such skill" });
      }
      return { text: mockSkillMd(skill) };
    }),

    mockContractRoute("getProjectFit", ({ params }) =>
      findProject(state, params.id) === undefined ? noSuchProject() : state.fit,
    ),

    mockContractRoute("listExtensions", ({ params }) => {
      const project = findProject(state, params.id);
      if (project === undefined) return noSuchProject();
      const settings = state.projectSettings.get(project.id);
      const extensions: ExtensionView[] = state.extensions.map((extension) => ({
        ...extension,
        enabled: isExtensionEnabled({
          name: extension.id,
          global: state.global,
          project: settings,
        }),
      }));
      return { extensions };
    }),

    mockContractRoute("getGlobalSettings", () => ({ settings: state.global })),

    mockContractRoute("putGlobalSettings", ({ body }) => {
      state.global = body.settings;
      return { settings: state.global };
    }),

    mockContractRoute("listHarnesses", () => ({ harnesses: state.harnesses })),

    mockContractRoute("browseFs", ({ query }) => {
      if (query.path === undefined) {
        return {
          path: null,
          parent: null,
          entries: browseRoots(state).map((root) => entry(state, root)),
        };
      }
      const path = trimSlash(query.path);
      if (!underRoots(state, path)) return outsideRoots(path);
      if (!folderExists(state, path)) {
        return mockError({ status: 404, code: "not_found", message: `${path} does not exist.` });
      }
      const parent = parentOf(path);
      return {
        path,
        parent: browseRoots(state).includes(path) || !underRoots(state, parent) ? null : parent,
        entries: childEntries(state, path),
      };
    }),

    mockContractRoute("searchFs", ({ query }) => ({
      entries: fuzzysort
        .go(query.text, [...state.folders.keys()], { threshold: 0.2 })
        .filter((match) => underRoots(state, match.target))
        .map((match) => entry(state, match.target)),
    })),

    mockContractRoute("recentRepos", () => ({
      entries: [...state.folders.keys()]
        .map((path) => entry(state, path))
        .filter((folder) => folder.isGit && underRoots(state, folder.path))
        .map((folder, index) => ({ ...folder, changedAt: Date.now() - index * 3_600_000 })),
    })),

    mockContractRoute("folderFacts", ({ query }) => {
      const path = trimSlash(query.path);
      if (!folderExists(state, path)) {
        return mockError({ status: 404, code: "not_found", message: `${path} does not exist.` });
      }
      const folder = state.folders.get(path);
      return {
        name: baseName(path) || path,
        path,
        home: "/Users/dev",
        git:
          folder?.isGit === true
            ? {
                branch: folder.branch ?? null,
                ahead: 2,
                behind: 0,
                uncommitted: 3,
                lastCommit: {
                  subject: "Find a folder by name in Add project",
                  at: Date.now() - 40 * 60_000,
                },
                remote: `github.com/dev/${baseName(path)}`,
                files: 412,
              }
            : null,
        setup: { guide: "AGENTS.md", skills: 3, extensions: 0 },
      };
    }),

    mockContractRoute("gitInit", ({ body }) => {
      const path = trimSlash(body.path);
      if (!underRoots(state, path)) return outsideRoots(path);
      if (state.folders.get(path)?.isGit === true) {
        return mockError({
          status: 409,
          code: "conflict",
          message: `${path} is already a git repository.`,
        });
      }
      if (childEntries(state, path).length > 0) {
        return mockError({ status: 409, code: "conflict", message: `${path} is not empty.` });
      }
      if (!folderExists(state, parentOf(path))) {
        return mockError({
          status: 404,
          code: "not_found",
          message: `${parentOf(path)} does not exist.`,
        });
      }
      state.folders.set(path, { isGit: true, branch: "main" });
      return { entry: entry(state, path) };
    }),
  ];
}
