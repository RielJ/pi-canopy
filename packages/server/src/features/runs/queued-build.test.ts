/**
 * W7.2: a queued build's waiting message on the chat-list row, Cancel through
 * `POST /threads/:id/abort`, and the start that turns it into the run's one user message. Real
 * server and Harness on temp SQLite, the scripted faux provider, a temp git repository, and a build
 * cap of 1 so the second build waits.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  CreateRootResponseSchema,
  ListThreadsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { BuildQueue } from "@/features/build/queue";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { PendingBuilds } from "./build-runs";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];
let requestCount = 0;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-queued-");
  await mkdir(join(dir, "data"), { recursive: true });
  await mkdir(join(dir, "config"), { recursive: true });
  await writeFile(join(dir, "config", "config.json"), JSON.stringify({ maxConcurrentBuilds: 1 }));
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello canopy\n");
  repo.commit("initial");
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of open.splice(0)) await booted.server.close();
  await removeDir(dir);
});

async function boot(): Promise<RunsServer> {
  const booted = await bootRunsServer({ dir, provider: provider.provider });
  open.push(booted);
  return booted;
}

function rid(): string {
  requestCount += 1;
  return `queued-req-${requestCount}`;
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

async function userTexts(booted: RunsServer, threadId: string): Promise<string[]> {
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

/** Root A builds (held at its first request); root B's build waits behind it at Queued #1. */
async function queueBehindRunning(booted: RunsServer) {
  const a = await createRoot(booted, "Alpha");
  const b = await createRoot(booted, "Beta");
  const gate = held();
  provider.enqueue(gate.step);
  const sentA = await callApi(booted, "POST", `/threads/${a}/messages`, {
    requestId: rid(),
    text: "build alpha",
    mode: "build",
  });
  expect(sentA.status).toBe(202);
  await vi.waitFor(() => expect(provider.requests.length).toBe(1), { timeout: 10_000 });
  const sentB = await callApi(booted, "POST", `/threads/${b}/messages`, {
    requestId: rid(),
    text: "build beta",
    mode: "build",
    images: [{ mimeType: "image/png", data: PNG_BASE64 }],
  });
  expect(sentB.status).toBe(202);
  return { a, b, gate };
}

describe("queued build message (W7.2)", { timeout: 20_000 }, () => {
  it("the chat-list row carries the waiting message, and the transcript has none yet", async () => {
    const booted = await boot();
    const { a, b, gate } = await queueBehindRunning(booted);

    const queued = await row(booted, b);
    expect(queued.status).toEqual({ kind: "queued", position: 1 });
    expect(queued.queuedMessage).toEqual({ text: "build beta", imageCount: 1 });
    expect((await row(booted, a)).queuedMessage).toBeUndefined();
    expect(await userTexts(booted, b)).toEqual([]);

    gate.release();
  });

  it("Cancel (abort) removes the item and the message; the thread goes back to idle", async () => {
    const booted = await boot();
    const { b, gate } = await queueBehindRunning(booted);

    const res = await callApi(booted, "POST", `/threads/${b}/abort`, { requestId: rid() });
    expect(res.status).toBe(200);

    const after = await row(booted, b);
    expect(after.status).toEqual({ kind: "idle" });
    expect(after.queuedMessage).toBeUndefined();
    const harness = booted.server.harness;
    expect(await harness.snapshot(PendingBuilds, b, ctx)).toBeUndefined();
    expect((await harness.snapshot(BuildQueue, ctx))?.items ?? []).toEqual([]);

    // The slot frees and nothing starts for B: no worktree, no message.
    gate.release();
    await vi.waitFor(async () => expect((await row(booted, b)).status.kind).toBe("idle"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(booted.threads.projection().thread(b)?.doc.build).toBeUndefined();
    expect(await userTexts(booted, b)).toEqual([]);
    expect(provider.requests).toHaveLength(1);
  });

  it("the start turns the waiting message into exactly one user message", async () => {
    const booted = await boot();
    const { b, gate } = await queueBehindRunning(booted);
    provider.enqueue(answer("beta done"));
    // Every state B passes through: the row may drop the waiting message only once the transcript
    // holds it, or the web shows "No messages yet." in between.
    const projection = booted.threads.projection();
    const states: { queued: boolean; messages: number }[] = [];
    const unsubscribe = projection.subscribe((change) => {
      if (change.threadId !== b) return;
      states.push({
        queued: projection.runtime(b).queuedMessage !== null,
        messages: projection.thread(b)?.messageCount ?? 0,
      });
    });

    gate.release();
    await vi.waitFor(() => expect(provider.requests.length).toBe(2), { timeout: 10_000 });
    await vi.waitFor(async () => expect((await row(booted, b)).status.kind).toBe("idle"), {
      timeout: 10_000,
    });

    unsubscribe();
    expect(await userTexts(booted, b)).toEqual(["build beta"]);
    expect((await row(booted, b)).queuedMessage).toBeUndefined();
    expect(states.some((state) => !state.queued)).toBe(true);
    expect(states.filter((state) => !state.queued && state.messages === 0)).toEqual([]);
    expect(booted.threads.projection().thread(b)?.doc.build).toBeDefined();
  });

  it("the waiting message survives a restart", async () => {
    const first = await boot();
    const { b, gate } = await queueBehindRunning(first);
    open.splice(open.indexOf(first), 1);
    // Close waits for the held request, so release it while closing.
    const closing = first.server.close();
    gate.release();
    await closing;

    // A's run resumes on boot; hold it again so B keeps waiting.
    const again = held();
    provider.enqueue(again.step);
    const booted = await boot();
    await vi.waitFor(
      async () =>
        expect((await row(booted, b)).queuedMessage).toEqual({
          text: "build beta",
          imageCount: 1,
        }),
      { timeout: 10_000 },
    );
    again.release();
  });

  it("an archived thread's queued build keeps its place and launches once unarchived", async () => {
    const booted = await boot();
    const { b, gate } = await queueBehindRunning(booted);
    const patch = (archived: boolean) =>
      callApi(booted, "PATCH", `/threads/${b}`, { requestId: rid(), archived });
    expect((await patch(true)).status).toBe(200);

    // A's slot frees; B is held, not launched.
    gate.release();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(provider.requests).toHaveLength(1);
    const queue = await booted.server.harness.snapshot(BuildQueue, ctx);
    expect(queue?.items.map((item) => item.threadId)).toEqual([b]);

    provider.enqueue(answer("beta done"));
    expect((await patch(false)).status).toBe(200);
    await vi.waitFor(() => expect(provider.requests.length).toBe(2), { timeout: 10_000 });
    await vi.waitFor(async () => expect(await userTexts(booted, b)).toEqual(["build beta"]));
  });

  it("a build queued before its tree hit its budget waits until the budget is raised (K10)", async () => {
    const booted = await boot();
    const { b, gate } = await queueBehindRunning(booted);
    const setBudget = (budget: ThreadDoc["budget"]) =>
      booted.server.harness.commit(async (tx) => {
        const thread = booted.threads.projection().thread(b);
        if (thread === undefined) throw new Error("no thread");
        const row = await tx.doc(ThreadDocs, b, thread.doc);
        if (budget === undefined) delete row.budget;
        else row.budget = budget;
      }, ctx);
    await setBudget({ usd: 10, spentUsd: 11, overAt: Date.now() + 1 });

    // A's slot frees; B was queued before the pause, so it is held.
    gate.release();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(provider.requests).toHaveLength(1);
    const queue = await booted.server.harness.snapshot(BuildQueue, ctx);
    expect(queue?.items.map((item) => item.threadId)).toEqual([b]);

    provider.enqueue(answer("beta done"));
    await setBudget({ usd: 20, spentUsd: 11 });
    await vi.waitFor(() => expect(provider.requests.length).toBe(2), { timeout: 10_000 });
  });
});
