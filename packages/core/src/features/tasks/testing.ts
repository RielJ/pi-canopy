/** Test helper: a server with settings, trees, projects and tasks on the fake harness. */
import { join } from "node:path";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { FakeHarness, type FakeHarnessOptions } from "@/features/harness/fake/fake-harness";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createProjectsFeature } from "@/features/projects/feature";
import { createTreeProjectResolver } from "@/features/projects/tree-project";
import { createSettingsFeature } from "@/features/settings/feature";
import { createTopicRegistry, type TopicRegistry } from "@/features/sync/topics";
import { createTreesFeature, type TreesFeature } from "@/features/trees/feature";
import { createTasksFeature, type TasksFeature } from "./feature";

export type TasksTestServer = {
  readonly server: CanopyServer;
  readonly fake: FakeHarness;
  readonly trees: TreesFeature;
  readonly tasks: TasksFeature;
  readonly topics: TopicRegistry;
  readonly projectId: string;
  readonly repoPath: string;
  call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ readonly status: number; readonly json: unknown }>;
};

let requests = 0;
export const nextRequestId = (): string => `tasks-req-${(requests += 1)}`;

/** Boots in `dir`; `repoPath` must be a git repo inside `dir`. Reboot with the same `dir` to restart. */
export async function bootTasks({
  dir,
  repoPath,
  fake: options = {},
  defaultMode,
  now,
}: {
  dir: string;
  repoPath: string;
  fake?: FakeHarnessOptions;
  /** `build`: a new tree's head gets its own worktree. */
  defaultMode?: ThreadMode;
  now?: () => number;
}): Promise<TasksTestServer> {
  const fake = new FakeHarness(options);
  const registry = createHarnessRegistry([{ harness: fake }]);
  await registry.checkHealth(fake.id);
  const settings = createSettingsFeature({ defaultHarness: fake.id, piCheckBin: () => undefined });
  const topics = createTopicRegistry();
  const trees = createTreesFeature({
    registry,
    harness: fake.id,
    resolveProject: createTreeProjectResolver({ settings: () => settings.settings() }),
    tasks: () => tasks.service(),
  });
  const tasks: TasksFeature = createTasksFeature({
    settings,
    trees,
    registry,
    harness: fake.id,
    topics,
  });
  const server = await bootTestServer({
    dir,
    features: [
      settings,
      tasks,
      trees,
      createProjectsFeature({ settings, trees, registry, ...(now === undefined ? {} : { now }) }),
    ],
  });
  const { token } = await pair(server);
  const call: TasksTestServer["call"] = async (method, path, body) => {
    const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        origin: TEST_ORIGIN,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: await res.json() };
  };
  const globals = settings.settings().globalSettings();
  settings.settings().putGlobalSettings({
    ...globals,
    browseRoots: [join(repoPath, "..")],
    ...(defaultMode === undefined ? {} : { defaultMode }),
  });
  const existing = settings.settings().projectAt(repoPath);
  const projectId =
    existing?.id ??
    ProjectResponseSchema.parse(
      (await call("POST", "/projects", { requestId: nextRequestId(), path: repoPath })).json,
    ).project.id;
  return { server, fake, trees, tasks, topics, projectId, repoPath, call };
}

/** A tree whose head thread can take tasks; returns its head thread id. */
export async function startThread({ app }: { app: TasksTestServer }): Promise<string> {
  const res = await app.call("POST", "/roots", {
    requestId: nextRequestId(),
    repoPath: app.repoPath,
    projectId: app.projectId,
    message: "Go",
  });
  return CreateTreeResponseSchema.parse(res.json).tree.id;
}
