import {
  ListProjectsResponseSchema,
  ProjectResponseSchema,
  StatusQuerySchema,
  UpdateProjectRequestSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { ProjectView } from "@pi-canopy/shared/projects/project";
import { StatusViewSchema, type StatusView } from "@pi-canopy/shared/projects/status-view";
import { http, HttpResponse, type AnyHandler } from "msw";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 24, 9, 0);

/** The mock's first project. Roots and threads without a project mapping belong to it. */
export const MOCK_PROJECT_ID = "p-canopy";

/** Two projects, so the dev app shows the switcher and per-project scoping (AC-P1). */
export const MOCK_PROJECTS: ProjectView[] = [
  {
    id: MOCK_PROJECT_ID,
    path: "/code/pi-canopy",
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
    path: "/code/ship",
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

export interface ProjectsMockOptions {
  /** `GET /api/projects`. Default: {@link MOCK_PROJECTS}. */
  projects?: ProjectView[];
  /** `GET /api/status` counts and build info, without the project scoping. */
  status?: Partial<StatusView>;
}

export interface ProjectsMockState {
  projects: ProjectView[];
  /** Every valid `PATCH /api/projects/:id`, in order. */
  projectPatches: { id: string; touch?: true; name?: string; baseBranch?: string }[];
  status: StatusView;
}

export function projectsMockState(options: ProjectsMockOptions): ProjectsMockState {
  return {
    projects: structuredClone(options.projects ?? MOCK_PROJECTS),
    projectPatches: [],
    status: StatusViewSchema.parse({
      commit: "79027907",
      env: "dev",
      running: 0,
      queued: 0,
      globalRunning: 0,
      globalCap: 2,
      ...options.status,
    }),
  };
}

/**
 * `GET /api/projects`, `PATCH /api/projects/:id` and `GET /api/status`, parsed through the shared
 * schemas. `needsYou` is computed by the caller, which knows the threads.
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
    http.get("/api/projects", () =>
      HttpResponse.json(
        ListProjectsResponseSchema.parse({
          projects: state.projects.filter((p) => p.removedAt === undefined).map(view),
        }),
      ),
    ),
    http.patch("/api/projects/:id", async ({ request, params }) => {
      const body = UpdateProjectRequestSchema.safeParse(await request.json());
      const project = state.projects.find((p) => p.id === params.id);
      if (!body.success || project === undefined) {
        return HttpResponse.json(
          { error: { code: "not_found", message: "No such project" } },
          { status: body.success ? 404 : 400 },
        );
      }
      const { requestId: _requestId, ...patch } = body.data;
      state.projectPatches.push({ id: project.id, ...patch });
      if (patch.touch === true) project.lastUsedAt = Date.now();
      if (patch.name !== undefined) project.name = patch.name;
      if (patch.baseBranch !== undefined) project.baseBranch = patch.baseBranch;
      return HttpResponse.json(ProjectResponseSchema.parse({ project: view(project) }));
    }),
    http.get("/api/status", ({ request }) => {
      const query = StatusQuerySchema.safeParse(
        Object.fromEntries(new URL(request.url).searchParams),
      );
      const projectId = query.success ? query.data.projectId : undefined;
      return HttpResponse.json(StatusViewSchema.parse({ ...state.status, ...counts(projectId) }));
    }),
  ];
}
