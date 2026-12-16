import type { ProjectView } from "@pi-canopy/shared/contract/projects/project";
import { ProjectSettingsViewSchema } from "@pi-canopy/shared/contract/settings/project-settings";
import { effectiveDefaultModel } from "@pi-canopy/shared/projects/settings";
import {
  StatusViewSchema,
  type StatusView,
} from "@pi-canopy/shared/contract/projects/project-requests";
import { type AnyHandler } from "msw";
import { mockContractRoute, mockError } from "./mock-route";
import { createSettingsMockState, type SettingsMockState } from "./settings-mock";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 24, 9, 0);

/** The mock's first project. Roots and threads without a project mapping belong to it. */
export const MOCK_PROJECT_ID = "p-canopy";

/** Two projects, so the dev app shows the switcher and per-project scoping (AC-P1). */
export const MOCK_PROJECTS: ProjectView[] = [
  {
    id: MOCK_PROJECT_ID,
    path: "/Users/dev/code/pi-canopy",
    name: "pi-canopy",
    baseBranch: "main",
    createdAt: NOW - 30 * DAY,
    lastUsedAt: NOW - DAY,
    branch: "main",
    shortSha: "cb00f36c",
    needsYou: 0,
    pathMissing: false,
  },
  {
    id: "p-ship",
    path: "/Users/dev/code/shop",
    name: "Ship",
    baseBranch: "master",
    createdAt: NOW - 10 * DAY,
    lastUsedAt: NOW - 3 * DAY,
    branch: "master",
    shortSha: "79027907",
    needsYou: 0,
    pathMissing: false,
  },
];

/**
 * The mock API's default root-to-project map (FR-P4): `p-ship` owns the sample `root-docs`, so
 * switching projects shows different lists. Every other root belongs to {@link MOCK_PROJECT_ID}.
 */
export const MOCK_ROOT_PROJECTS: Readonly<Record<string, string>> = { "root-docs": "p-ship" };

export interface ProjectsMockOptions {
  /** `GET /api/projects` when `settings` is not given. Default: {@link MOCK_PROJECTS}. */
  projects?: ProjectView[];
  /**
   * The one projects, settings and folders state that this mock and `settings-mock.ts` share.
   * Default: {@link createSettingsMockState} with its projects replaced by `projects`.
   */
  settings?: SettingsMockState;
  /** `GET /api/status` counts and build info, without the project scoping. */
  status?: Partial<StatusView>;
}

export interface ProjectsMockState {
  /** The project list lives here, shared with `settingsHandlers`. */
  settings: SettingsMockState;
  /** Every valid `PATCH /api/projects/:id`, in order. */
  projectPatches: { id: string; touch?: true; name?: string; baseBranch?: string }[];
  status: StatusView;
}

/**
 * The default settings state with `projects` swapped in. Settings and live threads are keyed by
 * project id, so they are rebuilt for the new ids; the live threads move to the first project so
 * Remove is still refused there (FR-P6).
 */
function settingsFor(projects: ProjectView[]): SettingsMockState {
  const base = createSettingsMockState();
  const [first] = projects;
  const [threads] = base.liveThreads.values();
  return {
    ...base,
    projects,
    projectSettings: new Map(
      projects.map((project) => [
        project.id,
        ProjectSettingsViewSchema.parse({
          harness: "pi",
          name: project.name,
          baseBranch: project.baseBranch,
          previews: base.projectSettings.get(project.id)?.previews ?? [],
        }),
      ]),
    ),
    liveThreads: new Map(first && threads ? [[first.id, threads]] : []),
  };
}

export function projectsMockState(options: ProjectsMockOptions): ProjectsMockState {
  return {
    settings: options.settings ?? settingsFor(structuredClone(options.projects ?? MOCK_PROJECTS)),
    projectPatches: [],
    status: StatusViewSchema.parse({
      commit: "7902790",
      env: "dev",
      release: {
        sha: "79027907c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6",
        builtAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      },
      running: 0,
      queued: 0,
      buildsRunning: 0,
      buildLimit: 2,
      ...options.status,
    }),
  };
}

/**
 * `GET /api/projects`, `PATCH /api/projects/:id` and `GET /api/status`, parsed through the shared
 * schemas, over `state.settings.projects`. `needsYou` and the counts come from the caller, which
 * knows the threads. Add, remove and settings are in `settings-mock.ts`.
 */
export function projectsHandlers({
  state,
  needsYou,
  counts,
}: {
  state: ProjectsMockState;
  needsYou: (projectId: string) => number;
  counts: (projectId: string | undefined) => { running: number; queued: number };
}): AnyHandler[] {
  const view = (project: ProjectView): ProjectView => ({
    ...project,
    needsYou: needsYou(project.id),
  });
  return [
    mockContractRoute("listProjects", () => ({
      projects: state.settings.projects.filter((p) => p.removedAt === undefined).map(view),
    })),
    mockContractRoute("updateProject", ({ body, params }) => {
      const project = state.settings.projects.find(
        (p) => p.id === params.id && p.removedAt === undefined,
      );
      if (project === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such project" });
      }
      const { requestId: _requestId, ...patch } = body;
      state.projectPatches.push({ id: project.id, ...patch });
      if (patch.touch === true) project.lastUsedAt = Date.now();
      if (patch.name !== undefined) project.name = patch.name;
      if (patch.baseBranch !== undefined) project.baseBranch = patch.baseBranch;
      const settings = state.settings.projectSettings.get(project.id);
      if (settings !== undefined) {
        state.settings.projectSettings.set(project.id, {
          ...settings,
          name: project.name,
          baseBranch: project.baseBranch,
        });
      }
      return { project: view(project) };
    }),
    mockContractRoute("getStatus", ({ query }) => {
      const { projectId } = query;
      // The Model row (F31): project, then global settings, then the status state's own model.
      const own =
        projectId === undefined ? undefined : state.settings.projectSettings.get(projectId);
      const model =
        effectiveDefaultModel({ global: state.settings.global, project: own ?? {} }) ??
        state.status.model;
      return { ...state.status, ...counts(projectId), ...(model === undefined ? {} : { model }) };
    }),
  ];
}
