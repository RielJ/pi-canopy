/**
 * LF.12 row fields through the live server's composition (`composeFeatures`): `feature` on a
 * feature root (FR-I6, FR-M3), `driver` with its progress (FR-I12), and `pendingCompletion` from
 * `propose_complete` until the driver is Done (FR-I11).
 */
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  ListRootsResponseSchema,
  ListThreadsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import {
  PROPOSE_COMPLETE_TOOL_NAME,
  WRITE_SUMMARY_TOOL_NAME,
} from "@pi-canopy/shared/threads/agent-tools";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { composeFeatures } from "@/app/run-server";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { harnessThreadWriter } from "@/features/feature-roots/merge/feature";
import { createTestProject } from "@/features/projects/testing/create-test-project";
import { callApi } from "@/features/runs/testing/runs-server";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";

const ctx = BACKGROUND_CONTEXT;

type Booted = {
  readonly server: CanopyServer;
  readonly token: string;
} & Omit<ReturnType<typeof composeFeatures>, "features">;

let dir: string;
let provider: ScriptedProvider;
const open: Booted[] = [];
let requests = 0;
const nextRequestId = () => RequestIdSchema.parse(`views-req-${(requests += 1)}`);

beforeEach(async () => {
  dir = await tempDir("pi-canopy-feature-views-");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<Booted> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.provider.id,
    defaultModel: "faux-1",
  });
  const { features, ...composed } = composeFeatures({ homeDir: join(dir, "home") });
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
    providers: () => [provider.provider],
  });
  const { token } = await pair(server);
  const booted = { server, token, ...composed };
  open.push(booted);
  return booted;
}

function thread(booted: Booted, threadId: string) {
  const found = booted.threads.projection().thread(threadId);
  if (found === undefined) throw new Error(`no thread ${threadId}`);
  return found;
}

async function waitIdle(booted: Booted, threadId: string): Promise<void> {
  const conversation = await booted.server.harness.conversation(
    thread(booted, threadId).conversationId,
    ctx,
  );
  await vi.waitFor(async () => {
    await conversation?.waitForIdle(ctx);
    expect(provider.pending()).toBe(0);
  });
  await conversation?.waitForIdle(ctx);
}

async function addProject(booted: Booted) {
  const { project, repo } = await createTestProject({
    projects: booted.projects.service(),
    path: join(dir, "repo"),
  });
  return { id: project.id, repo };
}

async function createRoot(booted: Booted, project: { id: string; repo: { path: string } }) {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: nextRequestId(),
    title: "Feature root",
    repoPath: project.repo.path,
    projectId: project.id,
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

async function startDriver(booted: Booted, projectId: string): Promise<string> {
  provider.enqueue(answer("noted"));
  const res = await callApi(booted, "POST", `/projects/${projectId}/improve`, {
    requestId: nextRequestId(),
    text: "Improve the login flow",
  });
  expect(res.status).toBe(201);
  const { threadId } = CreatedThreadResponseSchema.parse(res.json);
  await waitIdle(booted, threadId);
  return threadId;
}

async function row(booted: Booted, threadId: string): Promise<ChatListItem> {
  const res = await callApi(booted, "GET", "/threads");
  const found = ListThreadsResponseSchema.parse(res.json).threads.find((t) => t.id === threadId);
  if (found === undefined) throw new Error(`no row ${threadId}`);
  return found;
}

async function addBranch(booted: Booted, rootId: string, title: string): Promise<string> {
  await booted.server.harness.commit(async (tx) => {
    await tx.appendEntry(thread(booted, rootId).conversationId, {
      kind: "canopy.test.message",
      model: [{ role: "user", content: "plan", timestamp: 1 }],
    });
  }, ctx);
  const res = await callApi(booted, "POST", `/threads/${rootId}/branches`, {
    requestId: nextRequestId(),
    title,
    brief: "Build it.",
    mode: "discuss",
  });
  expect(res.status).toBe(201);
  return CreatedThreadResponseSchema.parse(res.json).threadId;
}

describe("feature on a feature root (FR-I6, FR-M3)", { timeout: 30_000 }, () => {
  it("is present only on the feature root, with the merge and cleanup state", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const plain = await createRoot(booted, project);
    const featureRoot = await createRoot(booted, project);
    const write = harnessThreadWriter(booted.server.harness, booted.threads.projection());
    await write(featureRoot, (doc) => {
      doc.featureOf = "42";
      doc.featureBranch = "canopy/feat-login";
    });
    const roots = async () =>
      ListRootsResponseSchema.parse((await callApi(booted, "GET", "/roots")).json).roots;
    await vi.waitFor(async () =>
      expect((await roots()).find((r) => r.id === featureRoot)?.feature).toEqual({
        of: "42",
        branch: "canopy/feat-login",
        mergeState: "none",
      }),
    );
    expect((await roots()).find((r) => r.id === plain)).not.toHaveProperty("feature");
    expect((await roots()).find((r) => r.id === plain)?.projectId).toBe(project.id);

    await write(featureRoot, (doc) => {
      doc.mergeState = "conflict";
      doc.mergeConflictFiles = ["a.txt"];
      doc.cleanup = "offered";
    });
    await vi.waitFor(async () =>
      expect((await roots()).find((r) => r.id === featureRoot)?.feature).toEqual({
        of: "42",
        branch: "canopy/feat-login",
        mergeState: "conflict",
        conflictFiles: ["a.txt"],
        cleanup: "offered",
      }),
    );
  });
});

describe("driver on a driver row (FR-I2, FR-I12)", { timeout: 30_000 }, () => {
  it("counts the feature root's nodes, and done goes up when a node goes Done", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const driverId = await startDriver(booted, project.id);
    expect((await row(booted, driverId)).driver).toEqual({ waves: 0, autoWake: true });
    expect((await row(booted, driverId)).projectId).toBe(project.id);

    const rootId = await createRoot(booted, project);
    expect(await row(booted, rootId)).not.toHaveProperty("driver");
    const first = await addBranch(booted, rootId, "Node A");
    await addBranch(booted, rootId, "Node B");
    const write = harnessThreadWriter(booted.server.harness, booted.threads.projection());
    await write(driverId, (doc) => {
      doc.featureRootId = rootId;
      doc.waves = 1;
    });
    await vi.waitFor(async () =>
      expect((await row(booted, driverId)).driver).toEqual({
        featureRootId: rootId,
        waves: 1,
        autoWake: true,
        progress: { done: 0, total: 2, needsYou: 0 },
      }),
    );

    await write(first, (doc) => {
      doc.lifecycle = "completed";
    });
    await vi.waitFor(async () =>
      expect((await row(booted, driverId)).driver?.progress).toEqual({
        done: 1,
        total: 2,
        needsYou: 0,
      }),
    );
  });
});

describe("pendingCompletion on a driver row (FR-I11)", { timeout: 30_000 }, () => {
  it("appears after propose_complete and clears once feature-complete makes the driver Done", async () => {
    const booted = await boot();
    const project = await addProject(booted);
    const driverId = await startDriver(booted, project.id);
    expect(await row(booted, driverId)).not.toHaveProperty("pendingCompletion");

    provider.enqueue(
      callTools(toolCall(PROPOSE_COMPLETE_TOOL_NAME, { summary: "Login flow improved" })),
      answer("confirm when ready"),
    );
    const sent = await callApi(booted, "POST", `/threads/${driverId}/messages`, {
      requestId: nextRequestId(),
      text: "all done?",
      mode: "discuss",
    });
    expect(sent.status).toBe(202);
    await waitIdle(booted, driverId);
    await vi.waitFor(async () =>
      expect((await row(booted, driverId)).pendingCompletion).toEqual({
        summary: "Login flow improved",
      }),
    );

    provider.enqueue(
      callTools(toolCall(WRITE_SUMMARY_TOOL_NAME, { summary: "Shipped: login. Open: none." })),
      answer("done"),
    );
    const confirmed = await callApi(booted, "POST", `/threads/${driverId}/feature-complete`, {
      requestId: nextRequestId(),
    });
    expect(confirmed.status).toBe(200);
    await waitIdle(booted, driverId);
    await vi.waitFor(async () => {
      const done = await row(booted, driverId);
      expect(done.lifecycle).toBe("completed");
      expect(done).not.toHaveProperty("pendingCompletion");
    });
  });
});
