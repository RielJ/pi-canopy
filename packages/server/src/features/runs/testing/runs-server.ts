/**
 * Test helpers for the runs feature: a full server (auth, models, threads, runs) on a temp
 * directory whose only model provider is a scripted faux one. No network.
 */
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai/models";
import type { NeedsYouMode } from "@pi-canopy/shared/threads/run-settings";
import { pino } from "pino";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import type { ServerFeature } from "@/app/feature";
import { modelsFeature } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, pair, TEST_ORIGIN, writeJson } from "@/app/testing";
import { createPlansFeature } from "@/features/plans/feature";
import {
  createThreadsFeature,
  type ThreadsFeature,
  type ThreadsFeatureOptions,
} from "@/features/threads/feature";
import {
  createRunsFeature,
  NO_RUN_PARTICIPANTS,
  type RunsFeature,
  type RunsFeatureOptions,
} from "../feature";

export type RunsServer = {
  readonly server: CanopyServer;
  readonly threads: ThreadsFeature;
  readonly token: string;
  readonly dataDir: string;
};

/**
 * Boot on `dir`, reusing what an earlier boot left there. `withRuns: false` leaves the runs
 * feature out, as a server from before M1.6 would. `withPlans` adds the plan routes (W12).
 */
export async function bootRunsServer({
  dir,
  provider,
  modelId = "faux-1",
  needsYouMode = "ask_user",
  withRuns = true,
  withPlans = false,
  runs = {},
  after,
  settings = {},
  threadsOptions = {},
}: {
  dir: string;
  provider: Provider;
  modelId?: string;
  needsYouMode?: NeedsYouMode;
  withRuns?: boolean;
  withPlans?: boolean;
  /** More runs feature options (build limits, `projectOf`). Default participants: none. */
  runs?: Omit<RunsFeatureOptions, "threads" | "cavemanMode" | "participants"> &
    Partial<Pick<RunsFeatureOptions, "participants">>;
  /** Features listed after the runs feature (the status route), given the runs feature. */
  after?: (runs: RunsFeature, threads: ThreadsFeature) => ServerFeature[];
  /** More `settings.json` fields, such as `compaction`. */
  settings?: Readonly<Record<string, unknown>>;
  /** The pi engine's hooks into the threads feature. */
  threadsOptions?: Pick<ThreadsFeatureOptions, "piRoots" | "piRootStarter">;
}): Promise<RunsServer> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.id,
    defaultModel: modelId,
    ...settings,
  });
  const threads = createThreadsFeature({ needsYouMode: () => needsYouMode, ...threadsOptions });
  const features: ServerFeature[] = [modelsFeature, threads];
  if (withPlans) features.push(createPlansFeature({ threads }));
  if (withRuns) {
    const runsFeature = createRunsFeature({
      participants: NO_RUN_PARTICIPANTS,
      ...runs,
      threads,
      cavemanMode: "off",
      projectContextAgentDir: runs?.projectContextAgentDir ?? false,
    });
    features.push(runsFeature, ...(after?.(runsFeature, threads) ?? []));
  }
  const server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({ port: 7420 }),
    features,
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider],
  });
  const { token } = await pair(server);
  return { server, threads, token, dataDir: paths.dataDir };
}

/** One `/api` request; `token: ""` sends none. */
export async function callApi(
  { server, token }: Pick<RunsServer, "server" | "token">,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method,
    headers: {
      ...(token === "" ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: await res.json() };
}
