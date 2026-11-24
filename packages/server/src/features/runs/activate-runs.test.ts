/**
 * Work a branch (spec W5.1, W5.2): the first send to a DRAFT branch activates it and runs the
 * message; a branch with a dependency that is not Done needs `startAnyway`. Real server and Harness
 * on temp SQLite with the scripted faux provider.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import {
  ApiErrorSchema,
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  dir = await tempDir("pi-canopy-activate-runs-");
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

async function conversationOf(booted: RunsServer, threadId: string) {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return conversation;
}

async function waitIdle(booted: RunsServer, threadId: string): Promise<void> {
  await (await conversationOf(booted, threadId)).waitForIdle(ctx);
}

function userTexts(request: CapturedRequest): string[] {
  return request.messages.flatMap((m) => {
    if (m.role !== "user") return [];
    if (typeof m.content === "string") return [m.content];
    return [m.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")];
  });
}

/** The newest `canopy_context` section text sent in `messages`. */
function canopyContext(messages: readonly Message[]): string {
  const patches = messages.flatMap((m) =>
    m.role === "system" && m.sections !== undefined ? [m.sections] : [],
  );
  return patches.flatMap((patch) => patch[CANOPY_CONTEXT_SECTION_KEY] ?? []).at(-1) ?? "";
}

/** A root that answered its first message, with one fork (so it has an open group). */
async function rootWithGroup(booted: RunsServer): Promise<string> {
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

function send(booted: RunsServer, threadId: string, body: Record<string, unknown>) {
  return callApi(booted, "POST", `/threads/${threadId}/messages`, body);
}

/** Requests whose newest user message is `text`. */
function requestsFor(text: string): CapturedRequest[] {
  return provider.requests.filter((request) => userTexts(request).at(-1) === text);
}

describe("activate on first send (W5.1)", () => {
  it("activates a draft branch and runs the message, with the brief in its first context", async () => {
    const booted = await boot();
    const rootId = await rootWithGroup(booted);
    const branchId = await addBranch(booted, rootId, { title: "Cache", brief: "Pick a cache." });
    const projection = booted.threads.projection();
    expect(projection.thread(branchId)?.doc.lifecycle).toBe("draft");
    expect(projection.status(branchId)).toEqual({ kind: "ready" });

    provider.enqueue(answer("on it"));
    const res = await send(booted, branchId, { requestId: "first", text: "Go" });
    expect(res).toEqual({ status: 202, json: { ok: true } });
    await vi.waitFor(() => expect(requestsFor("Go")).toHaveLength(1));
    await waitIdle(booted, branchId);

    expect(projection.thread(branchId)?.doc.lifecycle).toBe("active");
    const [first] = requestsFor("Go");
    expect(userTexts(first!)).toEqual(["Go"]);
    expect(canopyContext(first!.messages)).toContain("Brief: Pick a cache.");
  });

  it("a retried send with the same requestId activates once and runs once", async () => {
    const booted = await boot();
    const rootId = await rootWithGroup(booted);
    const branchId = await addBranch(booted, rootId, { title: "Cache", brief: "Pick a cache." });

    provider.enqueue(answer("on it"));
    const body = { requestId: "same", text: "Go" };
    const [a, b] = await Promise.all([send(booted, branchId, body), send(booted, branchId, body)]);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    await vi.waitFor(() => expect(requestsFor("Go")).toHaveLength(1));
    await waitIdle(booted, branchId);
    expect((await send(booted, branchId, body)).status).toBe(202);
    await waitIdle(booted, branchId);

    expect(requestsFor("Go")).toHaveLength(1);
    const conversation = await conversationOf(booted, branchId);
    const inputs = (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items
      .flatMap((entry) => entry.model ?? [])
      .filter((message) => message.role === "user");
    expect(inputs).toHaveLength(1);
    expect(booted.threads.projection().thread(branchId)?.doc.lifecycle).toBe("active");
  });

  it("still refuses a dropped branch", async () => {
    const booted = await boot();
    const rootId = await rootWithGroup(booted);
    const branchId = await addBranch(booted, rootId, { title: "Cache", brief: "Pick a cache." });
    const drop = await callApi(booted, "POST", `/threads/${branchId}/drop`, { requestId: rid() });
    expect(drop.status).toBe(200);

    const res = await send(booted, branchId, { requestId: rid(), text: "Go", startAnyway: true });
    expect(res.status).toBe(409);
    expect(ApiErrorSchema.parse(res.json).error.code).toBe("conflict");
    expect(requestsFor("Go")).toHaveLength(0);
  });

  it("still refuses an archived draft", async () => {
    const booted = await boot();
    const rootId = await rootWithGroup(booted);
    const branchId = await addBranch(booted, rootId, { title: "Cache", brief: "Pick a cache." });
    const archive = await callApi(booted, "PATCH", `/threads/${branchId}`, {
      requestId: rid(),
      archived: true,
    });
    expect(archive.status).toBe(200);

    const res = await send(booted, branchId, { requestId: rid(), text: "Go", startAnyway: true });
    expect(res.status).toBe(409);
    expect(ApiErrorSchema.parse(res.json).error.code).toBe("conflict");
    expect(booted.threads.projection().thread(branchId)?.doc.lifecycle).toBe("draft");
  });

  it("a build send to a draft activates it and launches the build", async () => {
    const booted = await boot();
    const rootId = await rootWithGroup(booted);
    const branchId = await addBranch(booted, rootId, { title: "Cache", brief: "Pick a cache." });

    provider.enqueue(answer("built"));
    const res = await send(booted, branchId, { requestId: rid(), text: "Build", mode: "build" });
    expect(res).toEqual({ status: 202, json: { ok: true } });
    const projection = booted.threads.projection();
    await vi.waitFor(() => expect(projection.thread(branchId)?.doc.build).toBeDefined(), {
      timeout: 10_000,
    });
    await waitIdle(booted, branchId);
    expect(projection.thread(branchId)?.doc).toMatchObject({ lifecycle: "active", mode: "build" });
    expect(requestsFor("Build")).toHaveLength(1);
  });
});

describe("start anyway (W5.2)", () => {
  it("refuses a branch waiting on a sibling unless the send carries startAnyway", async () => {
    const booted = await boot();
    const rootId = await rootWithGroup(booted);
    const schemaId = await addBranch(booted, rootId, { title: "Schema", brief: "Define it." });
    const apiId = await addBranch(booted, rootId, {
      title: "API",
      brief: "Wire it.",
      dependsOn: [schemaId],
    });
    const projection = booted.threads.projection();
    expect(projection.status(apiId)).toEqual({ kind: "waiting_on_sibling" });

    const refused = await send(booted, apiId, { requestId: "api-1", text: "Go" });
    expect(refused.status).toBe(409);
    expect(ApiErrorSchema.parse(refused.json).error).toMatchObject({
      code: "waiting_on_sibling",
      message: "1 dependency isn't Done",
    });
    expect(projection.thread(apiId)?.doc.lifecycle).toBe("draft");

    provider.enqueue(answer("on it"));
    const started = await send(booted, apiId, {
      requestId: "api-1",
      text: "Go",
      startAnyway: true,
    });
    expect(started).toEqual({ status: 202, json: { ok: true } });
    await vi.waitFor(() => expect(requestsFor("Go")).toHaveLength(1));
    await waitIdle(booted, apiId);
    expect(projection.thread(apiId)?.doc.lifecycle).toBe("active");

    // Active now: later sends need no override.
    provider.enqueue(answer("more"));
    const later = await send(booted, apiId, { requestId: "api-2", text: "Again" });
    expect(later.status).toBe(202);
    await vi.waitFor(() => expect(requestsFor("Again")).toHaveLength(1));
    await waitIdle(booted, apiId);
  });

  it("a build send to a waiting branch also needs startAnyway", async () => {
    const booted = await boot();
    const rootId = await rootWithGroup(booted);
    const schemaId = await addBranch(booted, rootId, { title: "Schema", brief: "Define it." });
    const apiId = await addBranch(booted, rootId, {
      title: "API",
      brief: "Wire it.",
      dependsOn: [schemaId],
    });
    const body = { requestId: rid(), text: "Build", mode: "build" };
    const refused = await send(booted, apiId, body);
    expect(refused.status).toBe(409);
    expect(ApiErrorSchema.parse(refused.json).error.code).toBe("waiting_on_sibling");
    expect(booted.threads.projection().thread(apiId)?.doc.lifecycle).toBe("draft");
  });
});
