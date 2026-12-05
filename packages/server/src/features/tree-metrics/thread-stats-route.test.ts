/**
 * `GET /threads/:id/stats` (chat side panel SP-5 to SP-8): real server and Harness on temp SQLite
 * with the scripted faux provider, which estimates usage for each answer.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { ThreadStatsSchema } from "@pi-canopy/shared/tree-metrics/thread-stats";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "@/features/runs/testing/runs-server";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import { createTreeMetricsFeature } from "./feature";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-thread-stats-");
  await mkdir(join(dir, "data"), { recursive: true });
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("initial");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<RunsServer> {
  const booted = await bootRunsServer({
    dir,
    provider: provider.provider,
    after: (runs, threads) => [
      createTreeMetricsFeature({ threads, accessOf: (id) => runs.threadAccess(id) }),
    ],
  });
  open.push(booted);
  return booted;
}

describe("GET /threads/:id/stats", () => {
  it("reports the thread's turns, tool calls, usage and last prompt size", async () => {
    const booted = await boot();
    provider.enqueue(callTools(toolCall("read", { path: "README.md" })));
    provider.enqueue(answer("It says hello."));
    const res = await callApi(booted, "POST", "/roots", {
      requestId: "req-1",
      title: "Root",
      repoPath: repo.path,
      message: "What does the README say?",
    });
    expect(res.status).toBe(201);
    const rootId = CreateRootResponseSchema.parse(res.json).root.id;
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2));
    const thread = booted.threads.projection().thread(rootId);
    if (thread === undefined) throw new Error("no root thread");
    const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
    await conversation?.waitForIdle(ctx);

    const stats = await callApi(booted, "GET", `/threads/${rootId}/stats`);
    expect(stats.status).toBe(200);
    const body = ThreadStatsSchema.parse(stats.json);
    expect(body.turns).toBe(1);
    expect(body.toolCalls).toEqual([{ name: "read", count: 1 }]);
    expect(body.usage.requests).toBe(2);
    expect(body.context?.provider).toBe(provider.model.provider);
    expect(body.context?.tokens).toBeGreaterThan(0);
    expect(body.lastRunAt).not.toBeNull();
    expect(body.owns).toBeNull();
  });

  it("reports a shell for a Discuss root with a repo: it edits, so bash runs any command", async () => {
    const booted = await boot();
    provider.enqueue(answer("Hi."));
    const res = await callApi(booted, "POST", "/roots", {
      requestId: "req-access",
      title: "Root",
      repoPath: repo.path,
      message: "Hello",
    });
    expect(res.status).toBe(201);
    const rootId = CreateRootResponseSchema.parse(res.json).root.id;
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1));

    const stats = await callApi(booted, "GET", `/threads/${rootId}/stats`);
    expect(ThreadStatsSchema.parse(stats.json).access).toEqual({ kind: "shell", run: "discuss" });
  });

  it("answers 404 for an unknown thread", async () => {
    const booted = await boot();
    const res = await callApi(booted, "GET", "/threads/999999/stats");
    expect(res.status).toBe(404);
  });
});
