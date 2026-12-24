/** Test helper: a server with the settings, trees and projects features on the fake harness. */
import type { CanopyServer } from "@/app/create-server";
import type { ServerFeature } from "@/app/feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { FakeHarness, type FakeHarnessOptions } from "@/features/harness/fake/fake-harness";
import { createHarnessRegistry, type HarnessRegistry } from "@/features/harness/registry/registry";
import { createProjectSetupFeature } from "@/features/project-setup/feature";
import { createSettingsFeature, type SettingsFeature } from "@/features/settings/feature";
import { createTopicRegistry, type TopicRegistry } from "@/features/sync/topics";
import { createTreesFeature, type TreesFeature } from "@/features/trees/feature";
import { createProjectsFeature } from "./feature";
import { createProjectSetupReader, createTreeProjectResolver } from "./tree-project";

export type ProjectsTestServer = {
  readonly server: CanopyServer;
  readonly fake: FakeHarness;
  readonly settings: SettingsFeature;
  readonly trees: TreesFeature;
  readonly topics: TopicRegistry;
  call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ readonly status: number; readonly json: unknown }>;
};

export async function bootProjects({
  dir,
  fake: options = {},
  now,
  piCheckBin,
  more = () => [],
}: {
  dir: string;
  fake?: FakeHarnessOptions;
  now?: () => number;
  /** Default: none, so no test finds the real pi-check. */
  piCheckBin?: string;
  more?: (parts: {
    settings: SettingsFeature;
    trees: TreesFeature;
    registry: HarnessRegistry;
  }) => ServerFeature[];
}): Promise<ProjectsTestServer> {
  const fake = new FakeHarness(options);
  const registry = createHarnessRegistry([{ harness: fake }]);
  await registry.checkHealth(fake.id);
  const settings = createSettingsFeature({
    defaultHarness: fake.id,
    piCheckBin: () => piCheckBin,
  });
  const topics = createTopicRegistry();
  const projectSetup = createProjectSetupFeature({ settings, registry });
  const trees = createTreesFeature({
    topics: projectSetup.threadTopics(topics),
    registry,
    harness: fake.id,
    resolveProject: createTreeProjectResolver({ settings: () => settings.settings() }),
    projectSetup: createProjectSetupReader({ settings: () => settings.settings() }),
  });
  const projects = createProjectsFeature({
    settings,
    trees,
    registry,
    topics,
    onRemoved: (projectId) => projectSetup.closeAgent(projectId),
    onMoved: (projectId) => projectSetup.projectMoved(projectId),
    ...(now === undefined ? {} : { now }),
  });
  const server = await bootTestServer({
    dir,
    features: [settings, trees, projects, projectSetup, ...more({ settings, trees, registry })],
  });
  const { token } = await pair(server);
  return {
    server,
    fake,
    settings,
    trees,
    topics,
    async call(method, path, body) {
      const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          origin: TEST_ORIGIN,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const json: unknown = await res.json();
      return { status: res.status, json };
    },
  };
}
