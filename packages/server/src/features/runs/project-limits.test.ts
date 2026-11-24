/**
 * Loop factory FR-Q1, FR-Q2 (AC-Q1) through a real server: global cap 2, project A limited to 1.
 * A's two builds run one at a time while B's build runs beside A's. Real Harness on temp SQLite,
 * the scripted faux provider, and a temp git repository; `projectOf` maps roots to projects.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  CreateRootResponseSchema,
  ListThreadsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];
let requestCount = 0;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-project-limits-");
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
  return `limits-req-${requestCount}`;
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

async function sendBuild(booted: RunsServer, threadId: string, text: string): Promise<void> {
  const res = await callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: rid(),
    text,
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

async function row(booted: RunsServer, threadId: string): Promise<ChatListItem> {
  const res = await callApi(booted, "GET", "/threads");
  expect(res.status).toBe(200);
  const found = ListThreadsResponseSchema.parse(res.json).threads.find((t) => t.id === threadId);
  if (found === undefined) throw new Error(`no row ${threadId}`);
  return found;
}

describe("two-level build slots (AC-Q1)", { timeout: 30_000 }, () => {
  it("cap 2, A limit 1: A's builds serialize and B's build runs beside A's", async () => {
    const projects = new Map<string, string>();
    const booted = await bootRunsServer({
      dir,
      provider: provider.provider,
      runs: {
        buildLimits: () => ({
          globalCap: 2,
          projectLimit: (projectId) => (projectId === "A" ? 1 : undefined),
        }),
        projectOf: (threadId) => projects.get(threadId),
      },
    });
    open.push(booted);
    const a1 = await createRoot(booted, "Alpha one");
    const a2 = await createRoot(booted, "Alpha two");
    const b1 = await createRoot(booted, "Beta one");
    projects.set(a1, "A").set(a2, "A").set(b1, "B");

    const gateA1 = held();
    const gateB1 = held();
    provider.enqueue(gateA1.step, gateB1.step, answer("alpha two done"));

    await sendBuild(booted, a1, "build alpha one");
    await vi.waitFor(() => expect(provider.requests.length).toBe(1), { timeout: 10_000 });
    // A is full: A2 waits though a global slot is free; B1, queued after it, starts.
    await sendBuild(booted, a2, "build alpha two");
    await sendBuild(booted, b1, "build beta one");
    await vi.waitFor(() => expect(provider.requests.length).toBe(2), { timeout: 10_000 });
    expect((await row(booted, a2)).status).toEqual({ kind: "queued", position: 1 });

    // B1 ends: a global slot frees, but A still has no free slot.
    gateB1.release();
    await vi.waitFor(async () => expect((await row(booted, b1)).status.kind).not.toBe("running"), {
      timeout: 10_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(provider.requests).toHaveLength(2);
    expect((await row(booted, a2)).status).toEqual({ kind: "queued", position: 1 });

    // A1 ends: A2 starts.
    gateA1.release();
    await vi.waitFor(() => expect(provider.requests.length).toBe(3), { timeout: 10_000 });
    await vi.waitFor(
      () => expect(booted.threads.projection().thread(a2)?.doc.build).toBeDefined(),
      { timeout: 10_000 },
    );
  });
});
