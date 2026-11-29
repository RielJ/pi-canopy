/**
 * The faux model (`just start-faux`) drives a HEAD-led feature on the live composition, the run the
 * verify-pi-canopy `head-led` journey clicks through (thread-structure AC-B9): the driver proposes,
 * a yes launches, each node completes, the HEAD's settle turn marks the feature done, and the
 * user's merge lands it.
 */
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreatedThreadResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import { pino } from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { createServer, type CanopyServer } from "@/app/create-server";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { createTestProject } from "@/features/projects/testing/create-test-project";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  createFauxModel,
  FAUX_FEATURE_SUMMARY,
  FAUX_MODEL,
  FAUX_PLAN,
  FAUX_PLAN_TITLES,
} from "./faux-model";
import { composeFeatures } from "./run-server";

type Booted = { readonly server: CanopyServer; readonly token: string } & Omit<
  ReturnType<typeof composeFeatures>,
  "features"
>;

let dir: string;
let booted: Booted;
let requests = 0;
const nextRequestId = () => RequestIdSchema.parse(`faux-head-${(requests += 1)}`);

beforeEach(async () => {
  dir = await tempDir("pi-canopy-faux-head-");
  const provider = createFauxModel({ tokensPerSecond: 100_000 });
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: FAUX_MODEL.provider,
    defaultModel: FAUX_MODEL.id,
  });
  const { features, ...composed } = composeFeatures({
    homeDir: join(dir, "home"),
    modelTitles: false,
    checkLoadAverage: () => 0,
  });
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
  booted = { server, token, ...composed };
});

afterEach(async () => {
  await booted.server.close();
  await removeDir(dir);
});

async function waitIdle(threadId: string): Promise<void> {
  const found = booted.threads.projection().thread(threadId);
  if (found === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(
    found.conversationId,
    BACKGROUND_CONTEXT,
  );
  await conversation?.waitForIdle(BACKGROUND_CONTEXT);
}

async function post(path: string, body: object, status: number): Promise<unknown> {
  const res = await callApi(booted, "POST", path, { requestId: nextRequestId(), ...body });
  if (res.status !== status) throw new Error(`${path}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
}

it("drives a HEAD-led feature: plan, yes launches, settle marks done, merge (AC-B9)", async () => {
  const { project } = await createTestProject({
    projects: booted.projects.service(),
    path: join(dir, "repo"),
  });
  const projection = booted.threads.projection();
  const started = await post(
    `/projects/${project.id}/improve`,
    { text: `Dark mode ${FAUX_PLAN}` },
    201,
  );
  const driverId = CreatedThreadResponseSchema.parse(started).threadId;
  await vi.waitFor(() => expect(booted.threads.plans().list(driverId)).toHaveLength(1), {
    timeout: 5_000,
  });
  await waitIdle(driverId);

  await post(`/threads/${driverId}/messages`, { text: "yes" }, 202);
  const featureRootId = await vi.waitFor(
    () => {
      const id = projection.thread(driverId)?.doc.featureRootId;
      if (id === undefined) throw new Error("not launched yet");
      return id;
    },
    { timeout: 5_000 },
  );
  expect(projection.thread(featureRootId)?.doc.lead).toBe("head");
  const nodes = await vi.waitFor(
    () => {
      const ids = projection.forkGroups(featureRootId).flatMap((group) => group.branchIds);
      expect(ids.map((id) => projection.thread(id)?.doc.title)).toEqual([...FAUX_PLAN_TITLES]);
      return ids;
    },
    { timeout: 5_000 },
  );

  for (const id of nodes) {
    await waitIdle(id);
    await post(`/threads/${id}/complete`, {}, 200);
  }
  await vi.waitFor(
    () =>
      expect(projection.thread(featureRootId)?.doc.featureDone?.summary).toBe(FAUX_FEATURE_SUMMARY),
    { timeout: 10_000 },
  );

  await post(`/roots/${featureRootId}/merge-feature`, {}, 200);
  expect(projection.thread(featureRootId)?.doc.mergeState).toBe("merged");
}, 40_000);
