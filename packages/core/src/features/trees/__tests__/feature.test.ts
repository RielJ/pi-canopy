/**
 * The trees read routes and `POST /roots` on a real server with a temp `canopy.sqlite`, a temp git
 * repo and the fake harness. Every response parses with its shared schema.
 */
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import type { JsonObject } from "@pi-canopy/shared/json";
import { NeedsYouViewSchema } from "@pi-canopy/shared/needs-you/needs-you";
import {
  ListChatsResponseSchema,
  ListRowsResponseSchema,
  ThreadHeaderResponseSchema,
} from "@pi-canopy/shared/threads/thread-routes";
import { AnswerCardResponseSchema } from "@pi-canopy/shared/cards/project-cards";
import { CreatedThreadResponseSchema } from "@pi-canopy/shared/threads/thread-requests";
import {
  CreateTreeResponseSchema,
  ListTreesResponseSchema,
} from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { FakeHarness, type FakeHarnessOptions } from "@/features/harness/fake/fake-harness";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createTreesFeature, type TreesFeature } from "@/features/trees/feature";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";

let dir: string;
let repo: TempRepo;
let baseSha: string;
let server: CanopyServer | undefined;
let fake: FakeHarness;
let token: string;
let trees: TreesFeature;

async function boot(options: FakeHarnessOptions = {}): Promise<void> {
  fake = new FakeHarness(options);
  const registry = createHarnessRegistry([{ harness: fake }]);
  // The feature checks health without waiting; cache it first so the views are deterministic.
  await registry.checkHealth("pi");
  trees = createTreesFeature({ registry, harness: "pi" });
  server = await bootTestServer({ dir, features: [trees] });
  ({ token } = await pair(server));
}

async function call(path: string, init: { method?: string; body?: unknown } = {}) {
  if (server === undefined) throw new Error("server not booted");
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const json: unknown = await res.json();
  return { status: res.status, json };
}

async function createRoot(body: Record<string, unknown>) {
  const res = await call("/roots", {
    method: "POST",
    body: { requestId: "req-1", repoPath: repo.path, ...body },
  });
  expect(res.status).toBe(200);
  return CreateTreeResponseSchema.parse(res.json).tree;
}

/** A turn that calls one canopy tool. */
const toolTurn = (name: string, args: JsonObject): ScriptedTurn => ({
  steps: [{ kind: "toolCall", name, toolKind: "other", paths: [], args, output: "" }],
  usage: null,
});

beforeEach(async () => {
  dir = await tempDir("pi-canopy-trees-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "one\n");
  baseSha = repo.commit("first");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeDir(dir);
});

describe("POST /roots", () => {
  it("creates a tree and its head on the repo's checked-out branch", async () => {
    await boot();
    const tree = await createRoot({ title: "Plan the port" });
    expect(tree).toMatchObject({
      title: "Plan the port",
      repo: { path: repo.path, baseBranch: "main", baseSha },
      baseShortSha: baseSha.slice(0, 7),
      threadCount: 1,
      tree: { harness: "pi" },
    });
    expect(tree.tree.archived === false && tree.tree.capabilities.fork?.on).toBe(true);
    expect(fake.store.sessions.size).toBe(1);

    const trees = ListTreesResponseSchema.parse((await call("/roots")).json).trees;
    expect(trees.map((t) => t.id)).toEqual([tree.id]);
  });

  it("replays the same requestId without a second tree or session", async () => {
    await boot();
    const first = await createRoot({ title: "Once" });
    const again = await createRoot({ title: "Once" });
    expect(again).toEqual(first);
    expect(fake.store.sessions.size).toBe(1);
    expect(ListTreesResponseSchema.parse((await call("/roots")).json).trees).toHaveLength(1);
  });

  it("delivers the first message and titles the tree with its first line", async () => {
    await boot();
    fake.script([{ steps: [{ kind: "text", text: "On it." }], usage: null }]);
    const tree = await createRoot({ message: "\nPort the trees\nmore detail" });
    expect(tree.title).toBe("Port the trees");

    await vi.waitFor(async () => {
      const page = ListRowsResponseSchema.parse((await call(`/threads/${tree.id}/rows`)).json);
      expect(page.rows.map((row) => row.kind)).toEqual(["user", "assistant"]);
      expect(page.more).toBe(false);
    });
  });

  it("asks the user and passes the answer to the head", async () => {
    await boot();
    fake.script([toolTurn("ask_user", { question: "What name?" })]);
    const tree = await createRoot({ message: "Plan it" });
    const { waits } = trees.parts().nodes;
    const card = await vi.waitFor(() => {
      const [first] = waits.cardsOf(tree.id);
      if (first?.kind !== "prompt") throw new Error("no card yet");
      return first;
    });
    const answer = { kind: "text", text: "Ann" };
    const send = (path: string, value: unknown) =>
      call(path, { method: "POST", body: { requestId: "a1", answer: value } });
    const wrong = await send(`/cards/${card.id}/answer`, { kind: "confirm", value: true });
    expect(wrong.status).toBe(400);
    const res = await send(`/cards/${card.id}/answer`, answer);
    expect(AnswerCardResponseSchema.parse(res.json)).toEqual({ answer, delivery: "queued" });
    expect((await send("/cards/none/answer", answer)).status).toBe(404);
    await vi.waitFor(async () => {
      const page = ListRowsResponseSchema.parse((await call(`/threads/${tree.id}/rows`)).json);
      expect(page.rows.filter((row) => row.kind === "user")).toHaveLength(2);
    });
  });

  it("answers an ask of the head and decides an approval over their routes", async () => {
    await boot();
    const run = toolTurn("bash", {});
    fake.script([
      toolTurn("ask", { to: "you", kind: "product", question: "Which port?" }),
      { ...run, steps: [{ kind: "requireApproval" }, ...run.steps] },
    ]);
    const tree = await createRoot({ message: "Plan it" });
    const { waits } = trees.parts().nodes;
    const post = (path: string, body: JsonObject) =>
      call(`/threads/${tree.id}/${path}`, { method: "POST", body: { requestId: "a1", ...body } });
    const askId = await vi.waitFor(() => {
      const [first] = waits.cardsOf(tree.id);
      if (first?.kind !== "ask") throw new Error("no ask yet");
      return first.askId;
    });
    expect((await post("ask-answer", { askId: "none", answer: "1" })).status).toBe(404);
    expect((await post("ask-answer", { askId, answer: "8080" })).json).toEqual({ ok: true });

    // The answer starts the turn whose call needs an approval.
    const cardId = await vi.waitFor(() => {
      const [first] = waits.cardsOf(tree.id);
      if (first?.kind !== "approval") throw new Error("no approval yet");
      return first.id;
    });
    const saved = await post("approvals", { cardId, approve: true, allowAlways: true });
    expect(saved.status).toBe(400);
    const elsewhere = await call("/threads/none/approvals", {
      method: "POST",
      body: { requestId: "a1", cardId, approve: true },
    });
    expect(elsewhere.status).toBe(404);
    expect((await post("approvals", { cardId, approve: true })).json).toEqual({ ok: true });
    expect(waits.cardsOf(tree.id)).toEqual([]);

    const view = NeedsYouViewSchema.parse((await call(`/threads/${tree.id}/needs-you`)).json);
    expect(view.open).toEqual([]);
    expect(view.answered.map(({ answer }) => answer.text)).toEqual(["8080", "Approved"]);
    expect((await call("/threads/none/needs-you")).status).toBe(404);
  });

  it("forks the head over the route", async () => {
    await boot();
    const tree = await createRoot({ message: "Plan it" });
    await vi.waitFor(async () => {
      const page = ListRowsResponseSchema.parse((await call(`/threads/${tree.id}/rows`)).json);
      expect(page.rows).toHaveLength(2);
    });
    const body = { requestId: "fork-1", title: "Another way" };
    const res = await call(`/threads/${tree.id}/fork`, { method: "POST", body });
    expect(res.status).toBe(200);
    const { threadId } = CreatedThreadResponseSchema.parse(res.json);
    const page = ListRowsResponseSchema.parse((await call(`/threads/${threadId}/rows`)).json);
    expect(page.rows).toHaveLength(2);
  });

  it("refuses a path that is not a git repo", async () => {
    await boot();
    const res = await call("/roots", {
      method: "POST",
      body: { requestId: "req-bad", repoPath: dir, title: "Nope" },
    });
    expect(res.status).toBe(400);
    expect(ApiErrorSchema.parse(res.json).error.code).toBe("repo_invalid");
  });
});

describe("read routes", () => {
  it("lists chats and builds the head's header", async () => {
    await boot();
    const tree = await createRoot({ title: "Head" });

    const chats = ListChatsResponseSchema.parse((await call("/chats")).json).chats;
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({
      id: tree.id,
      rootId: tree.id,
      parentId: null,
      kind: "head",
      harness: "pi",
      status: { kind: "idle" },
    });
    const filtered = ListChatsResponseSchema.parse((await call(`/chats?rootId=other`)).json);
    expect(filtered.chats).toEqual([]);

    const header = ThreadHeaderResponseSchema.parse(
      (await call(`/threads/${tree.id}/header`)).json,
    ).header;
    expect(header).toMatchObject({ id: tree.id, title: "Head", dependsOn: [] });
  });

  it("answers 404 for an unknown thread", async () => {
    await boot();
    for (const path of ["/threads/nope/header", "/threads/nope/rows"]) {
      const res = await call(path);
      expect(res.status).toBe(404);
      expect(ApiErrorSchema.parse(res.json).error.code).toBe("not_found");
    }
  });

  it("pages rows by before and limit", async () => {
    await boot();
    fake.script([{ steps: [{ kind: "text", text: "Reply." }], usage: null }]);
    const tree = await createRoot({ message: "Hello" });
    await vi.waitFor(async () => {
      const page = ListRowsResponseSchema.parse((await call(`/threads/${tree.id}/rows`)).json);
      expect(page.rows).toHaveLength(2);
    });
    const newest = ListRowsResponseSchema.parse(
      (await call(`/threads/${tree.id}/rows?limit=1`)).json,
    );
    expect(newest.rows.map((row) => row.kind)).toEqual(["assistant"]);
    expect(newest.more).toBe(true);
    const before = newest.rows[0]?.key ?? "";
    const older = ListRowsResponseSchema.parse(
      (await call(`/threads/${tree.id}/rows?limit=1&before=${encodeURIComponent(before)}`)).json,
    );
    expect(older.rows.map((row) => row.kind)).toEqual(["user"]);
    expect(older.more).toBe(false);
  });

  it("shows a tree on an unavailable harness as offline, keeping its threads", async () => {
    await boot({
      health: { kind: "unavailable", reason: "pi is not installed", fixHint: "Install pi" },
    });
    const tree = await createRoot({ title: "Offline" });
    expect(tree.tree.archived === false && tree.tree.capabilities.fork).toEqual({
      on: false,
      reason: "The pi harness is offline: pi is not installed Install pi",
    });
    const chats = ListChatsResponseSchema.parse((await call("/chats")).json).chats;
    expect(chats.map((chat) => chat.id)).toEqual([tree.id]);
  });
});
