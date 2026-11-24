/**
 * Test helpers for project-scoped roots (loop factory FR-P3). A server composed with
 * `createScopedThreads` refuses `POST /roots` outside a project, as the real server does; one
 * composed with a bare `createThreadsFeature()` creates roots without a project.
 */
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import type { Project } from "@pi-canopy/shared/projects/project";
import {
  createThreadsFeature,
  type ThreadsFeature,
  type ThreadsFeatureOptions,
} from "@/features/threads/feature";
import { createTestRepo, type TestRepo } from "@/features/threads/testing";
import { createProjectsFeature, type ProjectsFeature } from "../feature";
import type { IsDriverAwake, ProjectWork } from "../live-work";
import type { ProjectService } from "../project-service";

/** The threads and projects features, wired as `run-server.ts` wires them. */
export function createScopedThreads(
  options: Omit<ThreadsFeatureOptions, "projects"> = {},
  projectOptions: { work?: () => ProjectWork; isDriverAwake?: IsDriverAwake } = {},
): {
  threads: ThreadsFeature;
  projects: ProjectsFeature;
} {
  const threads = createThreadsFeature({ ...options, projects: () => projects.service() });
  const projects = createProjectsFeature({ threads, ...projectOptions });
  return { threads, projects };
}

let requests = 0;

/** A git repo at `path` (see `createTestRepo`) registered as a project. */
export async function createTestProject({
  projects,
  path,
  name,
}: {
  projects: ProjectService;
  path: string;
  name?: string;
}): Promise<{ project: Project; repo: TestRepo }> {
  const repo = await createTestRepo(path);
  requests += 1;
  const result = await projects.add({
    requestId: RequestIdSchema.parse(`test-project-${requests}`),
    path: repo.path,
    ...(name === undefined ? {} : { name }),
  });
  if (result.kind !== "ok") throw new Error(`createTestProject ${path}: ${result.message}`);
  return { project: result.project, repo };
}
