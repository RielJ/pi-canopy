/**
 * Test helper: the live server's composition (`composeFeatures`) on a scripted provider in a temp
 * dir, listening on a free port, with a paired token and cookie, plus a project to file tasks in.
 */
import { join } from "node:path";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import { pino } from "pino";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { composeFeatures } from "@/app/run-server";
import { EMPTY_AUTH_CONTEXT, pair, TEST_ORIGIN, writeJson } from "@/app/testing";
import { createTestProject } from "@/features/projects/testing/create-test-project";
import type { ScriptedProvider } from "@/lib/durable/testing/scripted-provider";

export type TasksServer = {
  readonly server: CanopyServer;
  readonly token: string;
  readonly cookie: string;
  readonly port: number;
} & Omit<ReturnType<typeof composeFeatures>, "features">;

let requests = 0;
export const nextRequestId = () => RequestIdSchema.parse(`tasks-req-${(requests += 1)}`);

export async function bootTasksServer({
  dir,
  provider,
}: {
  dir: string;
  provider: ScriptedProvider;
}): Promise<TasksServer> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.provider.id,
    defaultModel: "faux-1",
  });
  const { features, ...composed } = composeFeatures({
    homeDir: join(dir, "home"),
    modelTitles: false,
    // Written for Durable trees; slice 47 moves these tests to pi.
    newTreeEngine: "durable",
  });
  const server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({ port: 0, trustedOrigins: [TEST_ORIGIN] }),
    features,
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider.provider],
  });
  const { token, cookie } = await pair(server);
  const { port } = await server.listen();
  return { server, token, cookie, port, ...composed };
}

/** A git repo in `dir/<name>` registered as a project. */
export async function addProject(booted: TasksServer, dir: string, name = "repo") {
  const { project, repo } = await createTestProject({
    projects: booted.projects.service(),
    path: join(dir, name),
  });
  return { id: project.id, repo };
}
