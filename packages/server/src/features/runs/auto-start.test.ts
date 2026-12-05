/**
 * FR-12a auto-start and W11.2 Start (`POST /threads/:id/start`): a Ready thread with `autoStart`
 * sends its first message (a pointer to the brief in `canopy_context`) once; Start does the same on demand and shares the
 * idempotency key, so a click during auto-start sends nothing more. Real server and Harness on temp
 * SQLite with the scripted faux provider.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  ApiErrorSchema,
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTO_START_MESSAGE } from "@/features/threads/lifecycle/auto-start";
import { ThreadDocs } from "@/features/threads/thread-docs";
import {
  answer,
  type CapturedRequest,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import { CANOPY_CONTEXT_SECTION_KEY } from "./canopy-context";
import { bootRunsServer, callApi, type RunsServer } from "./testing/runs-server";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./tools/testing/temp-repo";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TempRepo;
let provider: ScriptedProvider;
const open: RunsServer[] = [];

beforeEach(async () => {
  dir = await tempDir("pi-canopy-auto-start-");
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
  const booted = await bootRunsServer({ dir, provider: provider.provider });
  open.push(booted);
  return booted;
}

let requests = 0;
function rid(): string {
  requests += 1;
  return `req-${requests}`;
}

function lastUserText(request: CapturedRequest): string | undefined {
  return request.messages
    .flatMap((m) => {
      if (m.role !== "user") return [];
      if (typeof m.content === "string") return [m.content];
      return [m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
    })
    .at(-1);
}

/**
 * Requests that start the node whose brief is `brief`. Node context rec #1: the first message is
 * the auto-start pointer, and the brief rides in `canopy_context`.
 */
function requestsFor(brief: string): CapturedRequest[] {
  return provider.requests.filter(
    (request) =>
      lastUserText(request) === AUTO_START_MESSAGE &&
      request.messages.some(
        (m) =>
          m.role === "system" &&
          (m.sections?.[CANOPY_CONTEXT_SECTION_KEY] ?? "").includes(`Brief: ${brief}`),
      ),
  );
}

async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  await conversation?.waitForIdle(ctx);
}

/** A root that answered its first message, with one fork (so it has an open group). */
async function root(booted: RunsServer): Promise<string> {
  provider.enqueue(answer("root answer"));
  const res = await callApi(booted, "POST", "/roots", {
    requestId: rid(),
    title: "Root",
    repoPath: repo.path,
    message: "start",
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  await vi.waitFor(() => expect(provider.requests).toHaveLength(1));
  await waitIdle(booted, rootId);
  const fork = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
    requestId: rid(),
    title: "Fork",
  });
  expect(fork.status).toBe(201);
  return rootId;
}

async function addBranch(
  booted: RunsServer,
  rootId: string,
  input: { title: string; brief: string; dependsOn?: string[] },
): Promise<string> {
  const res = await callApi(booted, "POST", `/threads/${rootId}/branches`, {
    requestId: rid(),
    mode: "discuss",
    ...input,
  });
  expect(res.status).toBe(201);
  return CreatedThreadResponseSchema.parse(res.json).threadId;
}

/** Set `autoStart` directly; the plan-accept path that sets it belongs to another slice. */
async function setAutoStart(booted: RunsServer, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  await booted.server.harness.commit(async (tx) => {
    const row = await tx.doc(ThreadDocs, threadId, thread.doc);
    row.autoStart = true;
  }, ctx);
}

function archive(booted: RunsServer, threadId: string, archived: boolean) {
  return callApi(booted, "PATCH", `/threads/${threadId}`, { requestId: rid(), archived });
}

function start(booted: RunsServer, threadId: string) {
  return callApi(booted, "POST", `/threads/${threadId}/start`, { requestId: rid() });
}

describe("auto-start (FR-12a)", () => {
  it("sends the brief once when a Ready thread has autoStart, then clears it", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const branchId = await addBranch(booted, rootId, { title: "Cache", brief: "Pick a cache." });
    provider.enqueue(answer("on it"));
    await setAutoStart(booted, branchId);

    await vi.waitFor(() => expect(requestsFor("Pick a cache.")).toHaveLength(1));
    await waitIdle(booted, branchId);
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.thread(branchId)?.doc.autoStart).toBeUndefined());
    expect(projection.thread(branchId)?.doc.lifecycle).toBe("active");

    // A click after auto-start is a conflict: the thread is no longer Ready.
    expect((await start(booted, branchId)).status).toBe(409);
    expect(requestsFor("Pick a cache.")).toHaveLength(1);
  });

  it("waits for its dependency to be Done, then starts", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const schemaId = await addBranch(booted, rootId, { title: "Schema", brief: "Define it." });
    const apiId = await addBranch(booted, rootId, {
      title: "API",
      brief: "Build the API.",
      dependsOn: [schemaId],
    });
    await setAutoStart(booted, apiId);
    const projection = booted.threads.projection();
    expect(projection.status(apiId)?.kind).toBe("waiting_on_sibling");

    // The schema branch gets a start too; its answer is enqueued first.
    provider.enqueue(answer("schema done"));
    expect((await start(booted, schemaId)).status).toBe(202);
    await vi.waitFor(() => expect(requestsFor("Define it.")).toHaveLength(1));
    await waitIdle(booted, schemaId);
    expect(requestsFor("Build the API.")).toHaveLength(0);
    expect(projection.thread(apiId)?.doc.autoStart).toBe(true);

    provider.enqueue(answer("api on it"));
    await booted.server.harness.commit(async (tx) => {
      const thread = projection.thread(schemaId);
      if (thread === undefined) throw new Error("no schema thread");
      const row = await tx.doc(ThreadDocs, schemaId, thread.doc);
      row.lifecycle = "completed";
    }, ctx);
    await vi.waitFor(() => expect(requestsFor("Build the API.")).toHaveLength(1));
    await waitIdle(booted, apiId);
    await vi.waitFor(() => expect(projection.thread(apiId)?.doc.autoStart).toBeUndefined());
  });

  it("archiving clears autoStart and nothing is sent", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const schemaId = await addBranch(booted, rootId, { title: "Schema", brief: "Define it." });
    const apiId = await addBranch(booted, rootId, {
      title: "API",
      brief: "Build the API.",
      dependsOn: [schemaId],
    });
    await setAutoStart(booted, apiId);
    const res = await callApi(booted, "PATCH", `/threads/${apiId}`, {
      requestId: rid(),
      archived: true,
    });
    expect(res.status).toBe(200);
    expect(booted.threads.projection().thread(apiId)?.doc.autoStart).toBeUndefined();
    expect(requestsFor("Build the API.")).toHaveLength(0);
  });

  it("holds a thread under an archived root, keeping autoStart, and starts it on unarchive", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const branchId = await addBranch(booted, rootId, { title: "Cache", brief: "Pick a cache." });
    expect((await archive(booted, rootId, true)).status).toBe(200);
    await setAutoStart(booted, branchId);
    // Long enough for the watcher's pass after the change.
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(requestsFor("Pick a cache.")).toHaveLength(0);
    expect(booted.threads.projection().thread(branchId)?.doc.autoStart).toBe(true);
    const refused = await start(booted, branchId);
    expect(refused.status).toBe(409);
    expect(ApiErrorSchema.parse(refused.json).error.message).toBe("The thread's tree is archived");

    provider.enqueue(answer("on it"));
    expect((await archive(booted, rootId, false)).status).toBe(200);
    await vi.waitFor(() => expect(requestsFor("Pick a cache.")).toHaveLength(1));
  });
});

describe("POST /threads/:id/start (W11.2)", () => {
  it("sends the brief once; a repeated or concurrent click adds nothing", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const branchId = await addBranch(booted, rootId, { title: "Cache", brief: "Pick a cache." });
    provider.enqueue(answer("on it"));

    // The second click shares the first's in-flight start (202) or, once the thread is active,
    // finds it no longer Ready (409). Either way one send.
    const [a, b] = await Promise.all([start(booted, branchId), start(booted, branchId)]);
    expect([a.status, b.status]).toContain(202);
    expect([a.status, b.status].every((s) => s === 202 || s === 409)).toBe(true);
    expect((await start(booted, branchId)).status).toBe(409);
    await vi.waitFor(() => expect(requestsFor("Pick a cache.")).toHaveLength(1));
    await waitIdle(booted, branchId);
    expect(requestsFor("Pick a cache.")).toHaveLength(1);
  });

  it("refuses a thread that is not Ready with 409, and an unknown id with 404", async () => {
    const booted = await boot();
    const rootId = await root(booted);
    const schemaId = await addBranch(booted, rootId, { title: "Schema", brief: "Define it." });
    const apiId = await addBranch(booted, rootId, {
      title: "API",
      brief: "Build the API.",
      dependsOn: [schemaId],
    });
    const waiting = await start(booted, apiId);
    expect(waiting.status).toBe(409);
    expect(ApiErrorSchema.parse(waiting.json).error.message).toMatch(/not Ready/);
    expect((await start(booted, "999999")).status).toBe(404);
    expect(requestsFor("Build the API.")).toHaveLength(0);
  });
});
