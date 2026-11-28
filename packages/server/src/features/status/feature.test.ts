/**
 * `GET /status` (loop factory FR-Q3, FR-U1) through a real server: global cap 2, project A limited
 * to 1, A1 and B1 building and A2 queued. Real Harness on temp SQLite, the scripted faux provider
 * and a temp git repository.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import {
  effectiveDefaultModel,
  GlobalSettingsSchema,
  ProjectSettingsSchema,
} from "@pi-canopy/shared/projects/settings";
import { StatusViewSchema } from "@pi-canopy/shared/projects/status-view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "@/features/runs/testing/runs-server";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import { createStatusFeature } from "./feature";

let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];
let requestCount = 0;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-status-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello canopy\n");
  repo.commit("initial");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

function rid(): string {
  requestCount += 1;
  return `status-req-${requestCount}`;
}

async function createRoot(booted: RunsServer, title: string): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: rid(),
    title,
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

async function sendBuild(booted: RunsServer, threadId: string): Promise<void> {
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: rid(),
    text: "build it",
    mode: "build",
  });
  expect(res.status).toBe(202);
}

/** A provider step that answers only when `release` is called. */
function held(): { step: () => Promise<AssistantMessage>; release: () => void } {
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    step: async () => {
      await gate;
      return answer("done");
    },
    release: () => release(),
  };
}

async function status(booted: RunsServer, query = "") {
  const res = await callApi(booted, "GET", `/status${query}`);
  expect(res.status).toBe(200);
  return StatusViewSchema.parse(res.json);
}

describe("GET /status", { timeout: 30_000 }, () => {
  it("counts the project's runs, queue and build slots, version and env", async () => {
    const projects = new Map<string, string>();
    const limits = () => ({
      globalCap: 2,
      projectLimit: (projectId: string) => (projectId === "A" ? 1 : undefined),
    });
    const projectOf = (threadId: string) => projects.get(threadId);
    const booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      runs: { buildLimits: limits, projectOf },
      after: (runs) => [
        createStatusFeature({
          runs,
          limits,
          projectOf,
          build: async () => ({ commit: "abc1234", env: "prod" }),
        }),
      ],
    });
    open.push(booted);

    expect(await status(booted, "?projectId=A")).toEqual({
      commit: "abc1234",
      env: "prod",
      running: 0,
      queued: 0,
      buildsRunning: 0,
      buildLimit: 1,
      model: { provider: provider.provider.id, id: "faux-1" },
    });

    const a1 = await createRoot(booted, "Alpha one");
    const a2 = await createRoot(booted, "Alpha two");
    const b1 = await createRoot(booted, "Beta one");
    projects.set(a1, "A").set(a2, "A").set(b1, "B");
    const gateA1 = held();
    const gateB1 = held();
    provider.enqueue(gateA1.step, gateB1.step, answer("alpha two done"));
    await sendBuild(booted, a1);
    await vi.waitFor(() => expect(provider.requests.length).toBe(1), { timeout: 10_000 });
    await sendBuild(booted, a2);
    await sendBuild(booted, b1);
    await vi.waitFor(() => expect(provider.requests.length).toBe(2), { timeout: 10_000 });

    expect(await status(booted, "?projectId=A")).toMatchObject({
      running: 1,
      queued: 1,
      buildsRunning: 1,
      buildLimit: 1,
    });
    // B sets no limit: it gets the global default.
    expect(await status(booted, "?projectId=B")).toMatchObject({
      running: 1,
      queued: 0,
      buildsRunning: 1,
      buildLimit: 2,
    });
    const all = await status(booted);
    expect(all).toMatchObject({ running: 2, queued: 1, buildsRunning: 2 });
    expect(all.buildLimit).toBeUndefined();

    gateA1.release();
    gateB1.release();
    await vi.waitFor(
      async () =>
        expect(await status(booted)).toMatchObject({ running: 0, queued: 0, buildsRunning: 0 }),
      { timeout: 10_000 },
    );
  });

  it("reports the project model, else the global one, else the pi CLI default (F31)", async () => {
    const projectModel = { provider: "anthropic", id: "claude-project" };
    const globalModel = { provider: "anthropic", id: "claude-global" };
    let global = GlobalSettingsSchema.parse({ defaultModel: globalModel });
    const own = new Map([
      [
        "A",
        ProjectSettingsSchema.parse({ name: "a", baseBranch: "main", defaultModel: projectModel }),
      ],
      ["B", ProjectSettingsSchema.parse({ name: "b", baseBranch: "main" })],
    ]);
    const booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      after: (runs) => [
        createStatusFeature({
          runs,
          build: async () => ({ commit: "abc1234", env: "dev" }),
          settings: {
            defaultModel: (id) =>
              effectiveDefaultModel({
                global,
                project: (id === undefined ? undefined : own.get(id)) ?? {},
              }) ?? undefined,
          },
        }),
      ],
    });
    open.push(booted);

    expect((await status(booted, "?projectId=A")).model).toEqual(projectModel);
    expect((await status(booted, "?projectId=B")).model).toEqual(globalModel);
    expect((await status(booted)).model).toEqual(globalModel);
    global = GlobalSettingsSchema.parse({});
    expect((await status(booted, "?projectId=B")).model).toEqual({
      provider: provider.provider.id,
      id: "faux-1",
    });
  });

  it("reports the pi CLI default model without a projects service", async () => {
    const booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      after: (runs) => [
        createStatusFeature({ runs, build: async () => ({ commit: "abc1234", env: "dev" }) }),
      ],
    });
    open.push(booted);
    expect((await status(booted, "?projectId=A")).model).toEqual({
      provider: provider.provider.id,
      id: "faux-1",
    });
  });

  it("rejects an empty projectId", async () => {
    const booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      after: (runs) => [
        createStatusFeature({ runs, build: async () => ({ commit: "abc1234", env: "dev" }) }),
      ],
    });
    open.push(booted);
    const res = await callApi(booted, "GET", "/status?projectId=");
    expect(res.status).toBe(400);
    expect(await status(booted)).toMatchObject({ buildsRunning: 0, env: "dev" });
  });
});
