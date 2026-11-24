/**
 * Reopen and group pull (W10.5, slice F) through a real server and Harness on temp SQLite, without
 * the runs feature: `POST /threads/:id/reopen` makes a Done branch active and reopens its settled
 * group, so re-completing it submits one new synthesis with only its summary;
 * `POST /forks/:groupId/pull` pulls every Done, not-yet-pulled branch summary into the parent; and
 * a settle synthesis lists pulled branches by title only.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, EntryRecord, Harness } from "@earendil-works/pi-durable";
import {
  ApiErrorSchema,
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import {
  PULLED_SUMMARY_ENTRY_KIND,
  SYNTHESIS_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature, type ThreadsFeature } from "./feature";
import { forkGroupViews } from "./forks/fork-views";
import { appendUserMessage, conversationIdOf, createTestRepo, type TestRepo } from "./testing";
import { ForksDocs } from "./thread-docs";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TestRepo;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-reopen-")));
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

async function call(booted: Booted, path: string, body: unknown) {
  const res = await booted.server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${booted.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

let requests = 0;
function rid(): string {
  requests += 1;
  return `reopen-req-${requests}`;
}

function errorCode(json: unknown): string {
  return ApiErrorSchema.parse(json).error.code;
}

/** A root with one user entry and a fork group of `titles` branches. */
async function groupOf(booted: Booted, titles: readonly string[]) {
  const res = await call(booted, "/roots", {
    requestId: rid(),
    title: "Root",
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  const { harness } = booted.server;
  const rootConversation = await conversationIdOf(harness, rootId);
  await appendUserMessage({ harness, conversationId: rootConversation, text: "m0", timestamp: 1 });
  const branchIds: string[] = [];
  for (const title of titles) {
    const created = await call(booted, `/threads/${rootId}/fork`, { requestId: rid(), title });
    expect(created.status).toBe(201);
    branchIds.push(CreatedThreadResponseSchema.parse(created.json).threadId);
  }
  const groupId = booted.threads.projection().thread(branchIds[0] ?? "")?.doc.forkGroupId ?? "";
  return { rootId, rootConversation, branchIds, groupId };
}

async function group(harness: Harness, parent: ConversationId, groupId: string) {
  const forks = await harness.snapshot(ForksDocs, parent, ctx);
  return forks?.groups.find((candidate) => candidate.id === groupId);
}

async function settledEntries(harness: Harness, id: ConversationId) {
  const conversation = await harness.conversation(id, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${id}`);
  await conversation.waitForIdle(ctx);
  return (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items;
}

function textOf(entry: EntryRecord): string {
  const message = entry.model?.[0];
  if (message?.role !== "user") return "";
  return typeof message.content === "string"
    ? message.content
    : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

/** The synthesis inputs of a conversation, oldest first. */
async function syntheses(harness: Harness, id: ConversationId): Promise<string[]> {
  return (await settledEntries(harness, id))
    .filter((entry) => entry.kind === SYNTHESIS_ENTRY_KIND)
    .map(textOf);
}

async function pulledEntries(harness: Harness, id: ConversationId) {
  return (await settledEntries(harness, id)).filter(
    (entry) => entry.kind === PULLED_SUMMARY_ENTRY_KIND,
  );
}

function complete(booted: Booted, id: string | undefined, summary: string) {
  return call(booted, `/threads/${id}/complete`, { requestId: rid(), summary });
}

function branchView(booted: Booted, rootId: string, id: string | undefined) {
  return forkGroupViews(booted.threads.projection(), rootId)
    .flatMap((candidate) => candidate.branches)
    .find((branch) => branch.id === id);
}

describe("POST /threads/:id/reopen (W10.5)", () => {
  it("reopens a settled group's branch; re-completing it submits one new synthesis with only its summary", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds, groupId } = await groupOf(booted, ["A", "B"]);
    const [a, b] = branchIds;
    expect((await complete(booted, a, "A first")).status).toBe(200);
    expect((await complete(booted, b, "B first")).status).toBe(200);
    expect(await syntheses(harness, rootConversation)).toHaveLength(1);
    expect(branchView(booted, rootId, b)).toMatchObject({ canReopen: true, summary: "B first" });

    const requestId = rid();
    const reopened = await call(booted, `/threads/${b}/reopen`, { requestId });
    expect(reopened).toEqual({ status: 200, json: { ok: true } });
    expect(await group(harness, rootConversation, groupId)).toMatchObject({
      state: "open",
      round: 1,
      reopened: [b],
    });
    expect(booted.threads.projection().thread(b ?? "")?.doc.lifecycle).toBe("active");
    const view = branchView(booted, rootId, b);
    expect(view?.canReopen).toBe(false);
    expect(view?.summary).toBeUndefined();
    // A replay of the same request is acknowledged and changes nothing.
    expect((await call(booted, `/threads/${b}/reopen`, { requestId })).status).toBe(200);
    expect((await group(harness, rootConversation, groupId))?.round).toBe(1);

    expect((await complete(booted, b, "B second")).status).toBe(200);
    expect((await group(harness, rootConversation, groupId))?.state).toBe("settled");
    const after = await syntheses(harness, rootConversation);
    expect(after).toHaveLength(2);
    expect(after[1]).toContain("### B: done\n\nB second");
    expect(after[1]).not.toContain("### A");
    expect(after[1]).not.toContain("B first");
    expect((await group(harness, rootConversation, groupId))?.reopened).toBeUndefined();

    // The same reopen request replayed after re-completion does not reopen the branch again.
    expect((await call(booted, `/threads/${b}/reopen`, { requestId })).status).toBe(200);
    expect(booted.threads.projection().thread(b ?? "")?.doc.lifecycle).toBe("completed");
    expect(await syntheses(harness, rootConversation)).toHaveLength(2);
  });

  it("a second branch reopened while the group is open again joins the same round's synthesis", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootConversation, branchIds, groupId } = await groupOf(booted, ["A", "B", "C"]);
    const [a, b, c] = branchIds;
    await complete(booted, a, "A first");
    await complete(booted, b, "B first");
    await complete(booted, c, "C first");
    expect(await syntheses(harness, rootConversation)).toHaveLength(1);

    expect((await call(booted, `/threads/${a}/reopen`, { requestId: rid() })).status).toBe(200);
    expect((await call(booted, `/threads/${b}/reopen`, { requestId: rid() })).status).toBe(200);
    expect(await group(harness, rootConversation, groupId)).toMatchObject({
      state: "open",
      round: 1,
      reopened: [a, b],
    });

    expect((await complete(booted, a, "A second")).status).toBe(200);
    expect((await group(harness, rootConversation, groupId))?.state).toBe("open");
    expect(await syntheses(harness, rootConversation)).toHaveLength(1);
    expect((await complete(booted, b, "B second")).status).toBe(200);

    const all = await syntheses(harness, rootConversation);
    expect(all).toHaveLength(2);
    const next = all[1] ?? "";
    expect(next.split("### A: done\n\nA second")).toHaveLength(2);
    expect(next.split("### B: done\n\nB second")).toHaveLength(2);
    expect(next.match(/^### /gm)).toHaveLength(2);
    expect(next).not.toContain("### C");
  });

  it("reopening in a group that has not settled yet keeps the one full synthesis", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootConversation, branchIds, groupId } = await groupOf(booted, ["A", "B"]);
    const [a, b] = branchIds;
    await complete(booted, a, "A first");
    expect((await call(booted, `/threads/${a}/reopen`, { requestId: rid() })).status).toBe(200);
    expect(await group(harness, rootConversation, groupId)).not.toHaveProperty("round");
    await complete(booted, a, "A second");
    await complete(booted, b, "B done");
    const all = await syntheses(harness, rootConversation);
    expect(all).toHaveLength(1);
    expect(all[0]).toContain("### A: done\n\nA second");
    expect(all[0]).toContain("### B: done\n\nB done");
  });

  it("refuses an unknown thread (404) and a branch that is not Done, or in a cancelled group (409)", async () => {
    const booted = await boot();
    const { branchIds, groupId } = await groupOf(booted, ["A", "B"]);
    const [a, b] = branchIds;
    const unknown = await call(booted, "/threads/999999/reopen", { requestId: rid() });
    expect([unknown.status, errorCode(unknown.json)]).toEqual([404, "not_found"]);
    const active = await call(booted, `/threads/${a}/reopen`, { requestId: rid() });
    expect([active.status, errorCode(active.json)]).toEqual([409, "conflict"]);

    await complete(booted, a, "A done");
    expect((await call(booted, `/forks/${groupId}/cancel`, { requestId: rid() })).status).toBe(200);
    const cancelled = await call(booted, `/threads/${a}/reopen`, { requestId: rid() });
    expect([cancelled.status, errorCode(cancelled.json)]).toEqual([409, "conflict"]);
    const dropped = await call(booted, `/threads/${b}/reopen`, { requestId: rid() });
    expect([dropped.status, errorCode(dropped.json)]).toEqual([409, "conflict"]);
  });

  it("refuses to reopen a settled group while another group is open on the parent (FR-7)", async () => {
    const booted = await boot();
    const { rootId, branchIds } = await groupOf(booted, ["A"]);
    await complete(booted, branchIds[0], "A done");
    const next = await call(booted, `/threads/${rootId}/fork`, { requestId: rid(), title: "C" });
    expect(next.status).toBe(201);
    expect(branchView(booted, rootId, branchIds[0])?.canReopen).toBe(false);
    const res = await call(booted, `/threads/${branchIds[0]}/reopen`, { requestId: rid() });
    expect([res.status, errorCode(res.json)]).toEqual([409, "conflict"]);
  });

  it("clears the parent's pull of the branch, so its new summary can be pulled again", async () => {
    const booted = await boot();
    const { rootId, branchIds } = await groupOf(booted, ["A", "B"]);
    const [a] = branchIds;
    await complete(booted, a, "A first");
    await call(booted, `/threads/${rootId}/pull`, { requestId: rid(), fromThreadId: a });
    expect(branchView(booted, rootId, a)?.pulled).toBe(true);
    await call(booted, `/threads/${a}/reopen`, { requestId: rid() });
    expect(branchView(booted, rootId, a)?.pulled).toBe(false);
  });
});

describe("POST /forks/:groupId/pull (W10.5)", () => {
  it("pulls every Done, not-yet-pulled branch once, and is idempotent", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds, groupId } = await groupOf(booted, ["A", "B", "C"]);
    const [a, b, c] = branchIds;
    await complete(booted, a, "A done");
    await complete(booted, b, "B done");
    await call(booted, `/threads/${rootId}/pull`, { requestId: rid(), fromThreadId: a });

    const requestId = rid();
    for (const id of [requestId, requestId, rid()]) {
      const res = await call(booted, `/forks/${groupId}/pull`, { requestId: id });
      expect(res).toEqual({ status: 200, json: { ok: true } });
    }
    const pulled = await pulledEntries(harness, rootConversation);
    expect(pulled.map((entry) => entry.data)).toEqual([
      { fromThreadId: a, title: "A", summary: "A done" },
      { fromThreadId: b, title: "B", summary: "B done" },
    ]);
    expect([a, b, c].map((id) => branchView(booted, rootId, id)?.pulled)).toEqual([
      true,
      true,
      false,
    ]);
    // Pulling starts no synthesis: C is still open.
    expect(await syntheses(harness, rootConversation)).toEqual([]);
  });

  it("answers 404 for an unknown group", async () => {
    const booted = await boot();
    const res = await call(booted, "/forks/no-such-group/pull", { requestId: rid() });
    expect([res.status, errorCode(res.json)]).toEqual([404, "not_found"]);
  });

  it("the settle synthesis lists pulled branches by title only", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootConversation, branchIds, groupId } = await groupOf(booted, ["A", "B"]);
    const [a, b] = branchIds;
    await complete(booted, a, "A secret result");
    await call(booted, `/forks/${groupId}/pull`, { requestId: rid() });
    await complete(booted, b, "B result");
    const [synthesis] = await syntheses(harness, rootConversation);
    expect(synthesis).toContain("### A: done (summary already pulled)");
    expect(synthesis).not.toContain("A secret result");
    expect(synthesis).toContain("### B: done\n\nB result");
  });
});
