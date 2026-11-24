import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  ApiErrorSchema,
  CreateRootResponseSchema,
  CreatedThreadResponseSchema,
  ListRootsResponseSchema,
  ListThreadsResponseSchema,
  PatchThreadResponseSchema,
  TrackerResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { MODE_CHANGE_ENTRY_KIND } from "@pi-canopy/shared/threads/transcript-entries";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature, type ThreadsFeature } from "./feature";
import { createThreadProjection, type ProjectionChange } from "./views/projection";
import { resolveRepo } from "./repo";
import { appendUserMessage, conversationIdOf, createTestRepo, type TestRepo } from "./testing";
import { PendingFirstMessages, ThreadDocs } from "./thread-docs";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TestRepo;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-threads-")));
  repo = await createTestRepo(join(dir, "repo"));
});

afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await rm(dir, { recursive: true, force: true });
});

type Booted = { server: CanopyServer; threads: ThreadsFeature; token: string };

async function boot(): Promise<Booted> {
  const threads = createThreadsFeature();
  const server = await bootTestServer({ dir, features: [modelsFeature, threads] });
  open.push(server);
  const { token } = await pair(server);
  return { server, threads, token };
}

async function closeServer(server: CanopyServer): Promise<void> {
  await server.close();
  open.splice(open.indexOf(server), 1);
}

async function call(
  { server, token }: Pick<Booted, "server" | "token">,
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

let requests = 0;
function createBody(overrides: Record<string, unknown> = {}) {
  requests += 1;
  return { requestId: `req-${requests}`, title: "My root", repoPath: repo.path, ...overrides };
}

async function createRoot(booted: Booted, overrides: Record<string, unknown> = {}) {
  const res = await call(booted, "POST", "/roots", createBody(overrides));
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root;
}

async function listThreads(booted: Booted, query = "") {
  const res = await call(booted, "GET", `/threads${query}`);
  expect(res.status).toBe(200);
  return ListThreadsResponseSchema.parse(res.json).threads;
}

async function listRoots(booted: Booted) {
  const res = await call(booted, "GET", "/roots");
  expect(res.status).toBe(200);
  return ListRootsResponseSchema.parse(res.json).roots;
}

function apiErrorCode(json: unknown): string {
  return ApiErrorSchema.parse(json).error.code;
}

describe("auth", () => {
  it("every threads route returns 401 without a session", async () => {
    const booted = await boot();
    const anonymous = { server: booted.server, token: "" };
    const routes: [string, string, unknown?][] = [
      ["GET", "/roots"],
      ["POST", "/roots", createBody()],
      ["GET", "/threads"],
      ["PATCH", "/threads/1", { requestId: "r", title: "x" }],
    ];
    for (const [method, path, body] of routes) {
      const res = await call(anonymous, method, path, body);
      expect({ method, path, status: res.status }).toEqual({ method, path, status: 401 });
      expect(apiErrorCode(res.json)).toBe("unauthorized");
    }
  });
});

describe("POST /roots (FR-1)", () => {
  it("creates a HEAD on the current branch with its short SHA, and stores the first message", async () => {
    const booted = await boot();
    const sha = repo.git("rev-parse", "--short", "main");
    const root = await createRoot(booted, { requestId: "first", message: "Plan the refactor" });

    expect(root).toMatchObject({
      title: "My root",
      repo: { path: repo.path, baseBranch: "main", baseSha: sha },
      baseShortSha: sha.slice(0, 7),
      threadCount: 1,
      statusCounts: { idle: 1 },
    });
    expect(await listThreads(booted)).toEqual([
      {
        id: root.id,
        shortId: root.id.slice(0, 4),
        rootId: root.id,
        parentId: null,
        kind: "head",
        title: "My root",
        mode: "discuss",
        lifecycle: "active",
        archived: false,
        messageCount: 0,
        status: { kind: "idle" },
        dependsOn: [],
        pulledFrom: [],
        settings: defaultRunSettingsView(),
        tags: [],
        suggestedTags: [],
        autoStart: false,
        lastActivityAt: root.createdAt,
      },
    ]);
    expect(await listRoots(booted)).toEqual([root]);
    // No model ran: the message waits for M1.6.
    expect(await booted.server.harness.snapshot(PendingFirstMessages, root.id, ctx)).toEqual({
      requestId: "first",
      text: "Plan the refactor",
    });
  });

  it("uses an explicit base branch", async () => {
    const booted = await boot();
    repo.git("branch", "feature");
    const root = await createRoot(booted, { baseBranch: "feature" });
    expect(root.repo.baseBranch).toBe("feature");
    expect(root.repo.baseSha).toBe(repo.git("rev-parse", "--short", "feature"));
  });

  it("rejects a relative repo path as repo_invalid", async () => {
    const booted = await boot();
    const res = await call(booted, "POST", "/roots", createBody({ repoPath: "relative/repo" }));
    expect(res.status).toBe(400);
    expect(apiErrorCode(res.json)).toBe("repo_invalid");
    expect(await resolveRepo({ repoPath: "relative/repo" })).toEqual({
      kind: "invalid",
      message: "repoPath must be absolute",
    });
  });

  it("rejects a directory with no .git as repo_invalid", async () => {
    const booted = await boot();
    const plain = join(dir, "plain");
    await mkdir(plain);
    const res = await call(booted, "POST", "/roots", createBody({ repoPath: plain }));
    expect(res.status).toBe(400);
    expect(ApiErrorSchema.parse(res.json).error).toEqual({
      code: "repo_invalid",
      message: `${plain} has no .git`,
    });
    expect(await listRoots(booted)).toEqual([]);
  });

  it("rejects an unknown base branch as repo_invalid and creates nothing", async () => {
    const booted = await boot();
    const res = await call(booted, "POST", "/roots", createBody({ baseBranch: "nope" }));
    expect(res.status).toBe(400);
    expect(ApiErrorSchema.parse(res.json).error).toEqual({
      code: "repo_invalid",
      message: "base branch nope not found or has no commits",
    });
    expect(await listRoots(booted)).toEqual([]);
    expect(await listThreads(booted)).toEqual([]);
  });

  it("returns bad_request for a body with no title", async () => {
    const booted = await boot();
    const res = await call(booted, "POST", "/roots", { requestId: "x", repoPath: repo.path });
    expect(res.status).toBe(400);
    expect(apiErrorCode(res.json)).toBe("bad_request");
  });

  it("is idempotent on requestId, also when two requests race", async () => {
    const booted = await boot();
    const body = createBody();
    const [a, b] = await Promise.all([
      call(booted, "POST", "/roots", body),
      call(booted, "POST", "/roots", body),
    ]);
    const again = await call(booted, "POST", "/roots", { ...body, title: "Changed" });
    expect([a.status, b.status].toSorted()).toEqual([200, 201]);
    expect(again.status).toBe(200);
    const ids = [a, b, again].map((res) => CreateRootResponseSchema.parse(res.json).root.id);
    expect(new Set(ids).size).toBe(1);
    const roots = await listRoots(booted);
    expect(roots).toHaveLength(1);
    expect(roots[0]?.title).toBe("My root");
  });
});

describe("GET /threads (FR-33)", () => {
  it("sorts by last activity, newest first, and hides archived threads unless asked", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const older = await createRoot(booted, { title: "Older" });
    const newer = await createRoot(booted, { title: "Newer" });
    const base = Math.max(older.createdAt, newer.createdAt);

    await appendUserMessage({
      harness,
      conversationId: await conversationIdOf(harness, newer.id),
      text: "hi",
      timestamp: base + 1_000,
    });
    expect((await listThreads(booted)).map((t) => [t.title, t.messageCount])).toEqual([
      ["Newer", 1],
      ["Older", 0],
    ]);

    await appendUserMessage({
      harness,
      conversationId: await conversationIdOf(harness, older.id),
      text: "later",
      timestamp: base + 2_000,
    });
    const listed = await listThreads(booted);
    expect(listed.map((t) => t.title)).toEqual(["Older", "Newer"]);
    expect(listed[0]?.lastActivityAt).toBe(base + 2_000);

    await call(booted, "PATCH", `/threads/${older.id}`, { requestId: "a1", archived: true });
    expect((await listThreads(booted)).map((t) => t.title)).toEqual(["Newer"]);
    expect((await listThreads(booted, "?archived=true")).map((t) => [t.title, t.status])).toEqual([
      ["Older", { kind: "archived" }],
      ["Newer", { kind: "idle" }],
    ]);
    expect(await listThreads(booted, `?rootId=${newer.id}`)).toHaveLength(1);
    expect(await listThreads(booted, "?rootId=999999")).toEqual([]);
  });

  it("rejects a bad archived flag", async () => {
    const booted = await boot();
    const res = await call(booted, "GET", "/threads?archived=maybe");
    expect(res.status).toBe(400);
    expect(apiErrorCode(res.json)).toBe("bad_request");
  });
});

describe("GET /tracker (W11.1)", () => {
  it("lists every root's threads in tracker order, filters by root and hides archived ones", async () => {
    const booted = await boot();
    const first = await createRoot(booted, { title: "First" });
    const second = await createRoot(booted, { title: "Second" });
    await call(booted, "PATCH", `/threads/${second.id}`, { requestId: "tr1", archived: true });
    const rows = async (query: string) => {
      const res = await call(booted, "GET", `/tracker${query}`);
      expect(res.status).toBe(200);
      return TrackerResponseSchema.parse(res.json).rows;
    };
    expect((await rows("")).map((row) => [row.title, row.rootTitle])).toEqual([["First", "First"]]);
    // Settled statuses sort last: the archived root follows the idle one even though it is newer.
    expect((await rows("?archived=true")).map((row) => row.id)).toEqual([first.id, second.id]);
    expect((await rows(`?rootId=${second.id}&archived=true`)).map((row) => row.id)).toEqual([
      second.id,
    ]);
    // An id shorter than 4 characters is its own short id.
    expect((await rows(""))[0]?.shortId).toBe(first.id);
    expect((await call(booted, "GET", "/tracker?archived=maybe")).status).toBe(400);
  });
});

describe("PATCH /threads/:id", () => {
  it("changes the title and the archived flag", async () => {
    const booted = await boot();
    const root = await createRoot(booted);

    const renamed = await call(booted, "PATCH", `/threads/${root.id}`, {
      requestId: "p1",
      title: "Renamed",
    });
    expect(renamed.status).toBe(200);
    expect(PatchThreadResponseSchema.parse(renamed.json).thread).toMatchObject({
      id: root.id,
      title: "Renamed",
      archived: false,
    });

    const archived = await call(booted, "PATCH", `/threads/${root.id}`, {
      requestId: "p2",
      archived: true,
    });
    expect(PatchThreadResponseSchema.parse(archived.json).thread).toMatchObject({
      title: "Renamed",
      archived: true,
      status: { kind: "archived" },
    });
    expect((await listRoots(booted))[0]).toMatchObject({
      title: "Renamed",
      statusCounts: { archived: 1 },
    });

    const restored = await call(booted, "PATCH", `/threads/${root.id}`, {
      requestId: "p3",
      archived: false,
    });
    expect(PatchThreadResponseSchema.parse(restored.json).thread.status).toEqual({ kind: "idle" });
  });

  it("404s an unknown thread and 400s fields this slice does not handle", async () => {
    const booted = await boot();
    const root = await createRoot(booted);
    const missing = await call(booted, "PATCH", "/threads/999999", { requestId: "x", title: "y" });
    expect(missing.status).toBe(404);
    expect(apiErrorCode(missing.json)).toBe("not_found");
    const settings = await call(booted, "PATCH", `/threads/${root.id}`, {
      requestId: "x",
      settings: { model: { provider: "nope", id: "missing" } },
    });
    expect(settings.status).toBe(400);
    expect(apiErrorCode(settings.json)).toBe("bad_request");
    const empty = await call(booted, "PATCH", `/threads/${root.id}`, { requestId: "x" });
    expect(empty.status).toBe(400);
  });
});

describe("thread projection", () => {
  it("survives a restart: the lists are identical after reopening the same SQLite", async () => {
    const first = await boot();
    const a = await createRoot(first, { title: "A", message: "first message" });
    await createRoot(first, { title: "B" });
    const { harness } = first.server;
    await appendUserMessage({
      harness,
      conversationId: await conversationIdOf(harness, a.id),
      text: "hello",
      timestamp: a.createdAt + 5_000,
    });
    await call(first, "PATCH", `/threads/${a.id}`, { requestId: "r1", title: "A renamed" });
    const before = {
      threads: await listThreads(first, "?archived=true"),
      roots: await listRoots(first),
    };
    expect(before.threads).toHaveLength(2);
    await closeServer(first.server);

    const second = await boot();
    const after = {
      threads: await listThreads(second, "?archived=true"),
      roots: await listRoots(second),
    };
    expect(after).toEqual(before);
    expect(after.threads[0]).toMatchObject({ title: "A renamed", messageCount: 1 });
  });

  it("applies an observeDoc change without rescanning", async () => {
    const booted = await boot();
    const root = await createRoot(booted);
    const projection = booted.threads.projection();
    const { harness } = booted.server;
    const changes: ProjectionChange[] = [];
    projection.subscribe((change) => changes.push(change));
    const observeDoc = vi.spyOn(harness, "observeDoc");
    const conversation = vi.spyOn(harness, "conversation");

    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, root.id, projectedDoc(booted, root.id));
      row.title = "Written elsewhere";
      row.lifecycle = "completed";
    }, ctx);

    // Applied by the time the commit resolves, with no new scan or observer.
    expect(projection.thread(root.id)?.doc.title).toBe("Written elsewhere");
    expect(projection.status(root.id)).toEqual({ kind: "done" });
    expect(changes).toContainEqual({ kind: "upsert", threadId: root.id });
    expect(observeDoc).not.toHaveBeenCalled();
    expect(conversation).not.toHaveBeenCalled();
    expect((await listThreads(booted))[0]?.title).toBe("Written elsewhere");
  });

  it("picks up a thread created by any commit that writes its row (e.g. a later fork)", async () => {
    const booted = await boot();
    const root = await createRoot(booted);
    const { harness } = booted.server;
    // Documents hold strict JSON: an absent optional field is omitted, never `undefined`.
    const { repo: _headOnly, ...rootRow } = projectedDoc(booted, root.id);
    const fork = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: async (tx, id) => {
          await tx.doc(ThreadDocs, String(id), {
            ...rootRow,
            kind: "fork",
            title: "Side branch",
            parentId: root.id,
            lifecycle: "draft",
          } satisfies ThreadDoc);
        },
      },
      ctx,
    );
    const projection = booted.threads.projection();
    await expect.poll(() => projection.thread(String(fork.id))?.doc.title).toBe("Side branch");
    const titles = (await listThreads(booted)).map((t) => [t.title, t.kind, t.status.kind]);
    expect(titles).toContainEqual(["Side branch", "fork", "ready"]);
    expect((await listRoots(booted))[0]?.threadCount).toBe(2);
  });

  it("carries each thread's pi.agent model, and follows a later model change", async () => {
    const booted = await boot();
    const root = await createRoot(booted);
    const { harness } = booted.server;
    const { repo: _headOnly, ...rootRow } = projectedDoc(booted, root.id);
    const fork = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: "other", modelId: "other-model" } },
        init: async (tx, id) => {
          await tx.doc(ThreadDocs, String(id), {
            ...rootRow,
            kind: "fork",
            title: "Other model",
            parentId: root.id,
          } satisfies ThreadDoc);
        },
      },
      ctx,
    );
    const projection = booted.threads.projection();
    const forkId = String(fork.id);
    await expect
      .poll(() => projection.thread(forkId)?.model)
      .toEqual({
        provider: "other",
        modelId: "other-model",
      });
    // No run set the root's agent yet: it follows the host default.
    expect(projection.thread(root.id)?.model).toBeUndefined();

    const changes: ProjectionChange[] = [];
    projection.subscribe((change) => changes.push(change));
    await fork.configure({ model: { provider: "third", modelId: "third-model" } }, ctx);
    await expect.poll(() => projection.thread(forkId)?.model?.modelId).toBe("third-model");
    expect(changes).toContainEqual({ kind: "upsert", threadId: forkId });
    await fork.configure({ model: null }, ctx);
    await expect.poll(() => projection.thread(forkId)?.model).toBeUndefined();
  });

  it("ignores a dependency missing from the projection and warns once per pair", async () => {
    const booted = await boot();
    const root = await createRoot(booted);
    const { harness } = booted.server;
    const { repo: _headOnly, ...rootRow } = projectedDoc(booted, root.id);
    const fork = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: async (tx, id) => {
          await tx.doc(ThreadDocs, String(id), {
            ...rootRow,
            kind: "fork",
            title: "Depends on a lost row",
            parentId: root.id,
            lifecycle: "draft",
            dependsOn: ["424242"],
          } satisfies ThreadDoc);
        },
      },
      ctx,
    );
    const forkId = String(fork.id);
    // A second projection over the same harness, with a logger the test can read.
    const lines: unknown[] = [];
    const log = pino({ level: "warn" }, { write: (line: string) => lines.push(JSON.parse(line)) });
    const projection = createThreadProjection({ harness, log, context: ctx });
    try {
      await projection.ready();
      expect(projection.status(forkId)).toEqual({ kind: "ready" });
      expect(projection.status(forkId)).toEqual({ kind: "ready" });
      expect(lines).toEqual([
        expect.objectContaining({
          level: 40,
          threadId: forkId,
          dependencyId: "424242",
          msg: "dependency missing from the thread projection; ignored (FR-12)",
        }),
      ]);
    } finally {
      projection.stop();
    }
  });
});

function projectedDoc(booted: Booted, id: string): ThreadDoc {
  const thread = booted.threads.projection().thread(id);
  if (thread === undefined) throw new Error(`no thread ${id}`);
  return thread.doc;
}

describe("PATCH /threads/:id settings (W10.3: global → root → thread)", () => {
  async function settingsOf(booted: Booted, id: string) {
    const all = await listThreads(booted);
    const found = all.find((t) => t.id === id);
    if (found === undefined) throw new Error(`thread ${id} not listed`);
    return found.settings;
  }

  async function patchSettings(booted: Booted, id: string, settings: unknown) {
    const res = await call(booted, "PATCH", `/threads/${id}`, {
      requestId: `settings-${(requests += 1)}`,
      settings,
    });
    expect(res.status).toBe(200);
    return PatchThreadResponseSchema.parse(res.json).thread.settings;
  }

  it("a root override reaches a child without its own, and a child override masks it", async () => {
    // Global level: the pi CLI default model.
    await mkdir(join(dir, "pi-agent"), { recursive: true });
    await writeFile(
      join(dir, "pi-agent", "settings.json"),
      JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-opus-5-5" }),
    );
    const booted = await boot();
    const root = await createRoot(booted);
    const { harness } = booted.server;
    await appendUserMessage({
      harness,
      conversationId: await conversationIdOf(harness, root.id),
      text: "hello",
      timestamp: 1000,
    });
    const branch = await call(booted, "POST", `/threads/${root.id}/branches`, {
      requestId: "child",
      title: "Child",
      brief: "child brief",
      mode: "build",
    });
    expect(branch.status).toBe(201);
    const childId = CreatedThreadResponseSchema.parse(branch.json).threadId;
    const globalModel = { provider: "anthropic", id: "claude-opus-5-5" };

    expect(await settingsOf(booted, childId)).toEqual({
      ...defaultRunSettingsView(),
      model: globalModel,
    });

    const rootLevel = {
      thinkingLevel: "high",
      needsYouMode: "text",
      buildExecution: "off_queue",
      autoComplete: true,
      extraInstructions: "Root rules.",
    } as const;
    expect(await patchSettings(booted, root.id, rootLevel)).toEqual({
      model: globalModel,
      ...rootLevel,
    });
    expect(await settingsOf(booted, childId)).toEqual({ model: globalModel, ...rootLevel });

    const childModel = { provider: "openai-codex", id: "gpt-6-luna" };
    expect(
      await patchSettings(booted, childId, {
        model: childModel,
        buildExecution: "queued",
        extraInstructions: "Child rules.",
      }),
    ).toEqual({
      ...rootLevel,
      model: childModel,
      buildExecution: "queued",
      extraInstructions: "Child rules.",
    });
    // The root keeps its own values.
    expect(await settingsOf(booted, root.id)).toEqual({ model: globalModel, ...rootLevel });

    // Clearing the child override inherits the root's again; the overrides survive a restart.
    await patchSettings(booted, childId, { extraInstructions: null });
    await closeServer(booted.server);
    const again = await boot();
    expect(await settingsOf(again, childId)).toEqual({
      ...rootLevel,
      model: childModel,
      buildExecution: "queued",
    });
  });
});

describe("PATCH /threads/:id mode (FR-4)", () => {
  async function modeChanges(booted: Booted, id: string) {
    const { harness } = booted.server;
    const conversation = await harness.conversation(await conversationIdOf(harness, id), ctx);
    if (conversation === undefined) throw new Error(`no conversation ${id}`);
    const page = await conversation.entries({ order: "ascending" }, 100, undefined, ctx);
    return page.items.filter((e) => e.kind === MODE_CHANGE_ENTRY_KIND).map((e) => e.data);
  }

  it("records one mode-change entry per change, and the same mode changes nothing", async () => {
    const booted = await boot();
    const root = await createRoot(booted);
    const toBuild = await call(booted, "PATCH", `/threads/${root.id}`, {
      requestId: "m1",
      mode: "build",
    });
    expect(toBuild.status).toBe(200);
    expect(PatchThreadResponseSchema.parse(toBuild.json).thread.mode).toBe("build");
    expect(projectedDoc(booted, root.id).mode).toBe("build");

    const same = await call(booted, "PATCH", `/threads/${root.id}`, {
      requestId: "m2",
      mode: "build",
    });
    expect(same.status).toBe(200);
    expect(await modeChanges(booted, root.id)).toEqual([{ from: "discuss", to: "build" }]);

    await call(booted, "PATCH", `/threads/${root.id}`, { requestId: "m3", mode: "discuss" });
    expect(await modeChanges(booted, root.id)).toEqual([
      { from: "discuss", to: "build" },
      { from: "build", to: "discuss" },
    ]);
    expect(projectedDoc(booted, root.id).mode).toBe("discuss");
  });
});

describe("execution on fork and add branch (W10.4)", () => {
  it("writes execution into the new branch's settings; without it the branch inherits", async () => {
    const booted = await boot();
    const root = await createRoot(booted);
    const { harness } = booted.server;
    await appendUserMessage({
      harness,
      conversationId: await conversationIdOf(harness, root.id),
      text: "hello",
      timestamp: 1000,
    });
    const created = async (path: string, body: object) => {
      const res = await call(booted, "POST", path, {
        requestId: `e-${path}-${JSON.stringify(body)}`,
        ...body,
      });
      expect(res.status).toBe(201);
      return CreatedThreadResponseSchema.parse(res.json).threadId;
    };
    const forked = await created(`/threads/${root.id}/fork`, {
      title: "Fork",
      execution: "off_queue",
    });
    const added = await created(`/threads/${root.id}/branches`, {
      title: "Branch",
      brief: "b",
      mode: "build",
      execution: "off_queue",
    });
    const plain = await created(`/threads/${root.id}/branches`, {
      title: "Plain",
      brief: "p",
      mode: "build",
    });
    expect(projectedDoc(booted, forked).settings).toEqual({ buildExecution: "off_queue" });
    expect(projectedDoc(booted, added).settings).toEqual({ buildExecution: "off_queue" });
    expect(projectedDoc(booted, plain).settings).toBeUndefined();
  });
});
