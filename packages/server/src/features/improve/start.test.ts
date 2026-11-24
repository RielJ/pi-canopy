/**
 * W13.3 Start: real server and Harness on temp SQLite, the scripted faux provider, a temp git
 * repository as the Improve repo, and a build cap of 1 so a second build waits.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  CreatedThreadResponseSchema,
  ImproveStateResponseSchema,
  ListRootsResponseSchema,
  ListThreadsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, pair, writeJson } from "@/app/testing";
import { createRunsFeature } from "@/features/runs/feature";
import { callApi } from "@/features/runs/testing/runs-server";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { createImproveFeature } from "./feature";
import { improveTitle } from "./start";

const ctx = BACKGROUND_CONTEXT;
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const StartResponseSchema = CreatedThreadResponseSchema.extend({ rootId: z.string() });

type Booted = { server: CanopyServer; threads: ThreadsFeature; token: string };

let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
let sourceDir: string;
const open: Booted[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-improve-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello canopy\n");
  repo.commit("initial");
  sourceDir = join(dir, "not-a-checkout");
  await mkdir(sourceDir);
  await writeJson(join(dir, "config", "config.json"), {
    maxConcurrentBuilds: 1,
    improve: { repoPath: repo.path },
  });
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
  const threads = createThreadsFeature();
  const runs = createRunsFeature({ threads, cavemanMode: "off" });
  const server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({ port: 7420 }),
    features: [modelsFeature, threads, runs, createImproveFeature({ threads, runs, sourceDir })],
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider.provider],
  });
  const { token } = await pair(server);
  const booted = { server, threads, token };
  open.push(booted);
  return booted;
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

async function start(booted: Booted, body: object, status = 201) {
  const res = await callApi(booted, "POST", "/improve", body);
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.json)}`);
  return StartResponseSchema.parse(res.json);
}

async function userTexts(booted: Booted, threadId: string): Promise<string[]> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items
    .flatMap((entry) => entry.model ?? [])
    .flatMap((message) => {
      if (message.role !== "user") return [];
      if (typeof message.content === "string") return [message.content];
      return message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    });
}

async function statusOf(booted: Booted, threadId: string) {
  const res = await callApi(booted, "GET", "/threads");
  const row = ListThreadsResponseSchema.parse(res.json).threads.find((t) => t.id === threadId);
  return row?.status;
}

describe("improveTitle", () => {
  it("keeps the first line, cut to 80 characters", () => {
    expect(improveTitle("  Fix the toolbar  \nmore detail")).toBe("Fix the toolbar");
    expect(improveTitle("x".repeat(100))).toBe("x".repeat(80));
  });
});

describe("POST /improve (W13.3)", { timeout: 20_000 }, () => {
  it("first Start creates the Improve root and a side quest; the next reuses the root", async () => {
    const booted = await boot();
    const gate = held();
    provider.enqueue(gate.step);
    const text = "Make the composer taller\n\nIt clips long drafts on a phone.";
    const first = await start(booted, { requestId: "imp-1", text, mode: "discuss" });

    const projection = booted.threads.projection();
    expect(projection.thread(first.rootId)?.doc).toMatchObject({
      kind: "head",
      title: "Improve",
      system: "improve",
      repo: { path: repo.path },
    });
    expect(projection.thread(first.threadId)?.doc).toMatchObject({
      kind: "side_quest",
      parentId: first.rootId,
      rootId: first.rootId,
      title: "Make the composer taller",
      brief: text,
      lifecycle: "active",
    });
    await vi.waitFor(async () => expect(await userTexts(booted, first.threadId)).toEqual([text]));

    const state = ImproveStateResponseSchema.parse((await callApi(booted, "GET", "/improve")).json);
    expect(state).toEqual({ repoPath: repo.path, rootId: first.rootId });
    const roots = ListRootsResponseSchema.parse((await callApi(booted, "GET", "/roots")).json);
    expect(roots.roots.find((r) => r.id === first.rootId)?.system).toBe("improve");

    gate.release();
    provider.enqueue(answer("ok"));
    const second = await start(booted, { requestId: "imp-2", text: "Second", mode: "discuss" });
    expect(second.rootId).toBe(first.rootId);
    expect(second.threadId).not.toBe(first.threadId);
    const improveRoots = projection.threads().filter((t) => t.doc.system === "improve");
    expect(improveRoots).toHaveLength(1);
  });

  it("two concurrent first Starts make one root", async () => {
    const booted = await boot();
    provider.enqueue(answer("a"));
    provider.enqueue(answer("b"));
    const [a, b] = await Promise.all([
      start(booted, { requestId: "c-1", text: "One", mode: "discuss" }),
      start(booted, { requestId: "c-2", text: "Two", mode: "discuss" }),
    ]);
    expect(a.rootId).toBe(b.rootId);
    expect(a.threadId).not.toBe(b.threadId);
  });

  it("a retried request returns the same thread and sends once", async () => {
    const booted = await boot();
    provider.enqueue(answer("ok"));
    const body = { requestId: "retry-1", text: "Once only", mode: "discuss" };
    const first = await start(booted, body);
    const again = await start(booted, body, 200);
    expect(again).toEqual(first);
    await vi.waitFor(async () =>
      expect(await userTexts(booted, first.threadId)).toEqual(["Once only"]),
    );
    expect(booted.threads.projection().threads()).toHaveLength(2);
  });

  it("refuses with 409 when no repo path is configured", async () => {
    await writeJson(join(dir, "config", "config.json"), {});
    const booted = await boot();
    const res = await callApi(booted, "POST", "/improve", { requestId: "nc-1", text: "Hi" });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.json)).toContain("improve_not_configured");
    expect(booted.threads.projection().threads()).toEqual([]);
  });

  it("build mode (the default) enters the build queue", async () => {
    const booted = await boot();
    const gate = held();
    provider.enqueue(gate.step);
    const running = await start(booted, { requestId: "b-1", text: "Build one" });
    await vi.waitFor(() => expect(provider.requests.length).toBe(1), { timeout: 10_000 });
    const queued = await start(booted, {
      requestId: "b-2",
      text: "Build two\nwith detail",
      images: [{ mimeType: "image/png", data: PNG_BASE64 }],
    });
    expect(await statusOf(booted, queued.threadId)).toEqual({ kind: "queued", position: 1 });
    const res = await callApi(booted, "GET", "/threads");
    const row = ListThreadsResponseSchema.parse(res.json).threads.find(
      (t) => t.id === queued.threadId,
    );
    expect(row?.queuedMessage).toEqual({ text: "Build two\nwith detail", imageCount: 1 });
    expect(booted.threads.projection().thread(running.threadId)?.doc.mode).toBe("build");
    gate.release();
  });
});
