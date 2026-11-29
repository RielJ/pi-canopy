import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ProviderDoc } from "@earendil-works/pi-durable";
import {
  ApiErrorSchema,
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  PatchThreadResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createBranchService } from "./branches";
import { createThreadsFeature, type ThreadsFeature } from "../feature";
import { ensureOpenGroup } from "./fork-groups";
import { appendUserMessage, conversationIdOf, createTestRepo, type TestRepo } from "../testing";
import { BranchRequests, ForksDocs, SideQuestBriefs, ThreadDocs } from "../thread-docs";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TestRepo;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-branches-")));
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

async function call(
  { server, token }: Booted,
  path: string,
  body: unknown,
): Promise<{ status: number; json: unknown }> {
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

/** A root with `messages` user entries; returns its id and its entry ids, oldest first. */
async function rootWithEntries(booted: Booted, messages = 2) {
  const res = await call(booted, "/roots", {
    requestId: "root",
    title: "Root",
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  const { harness } = booted.server;
  const conversationId = await conversationIdOf(harness, rootId);
  const entryIds: string[] = [];
  for (let i = 0; i < messages; i += 1) {
    await appendUserMessage({ harness, conversationId, text: `m${i}`, timestamp: 1000 + i });
    const latest = await harness.commit((tx) => tx.latestEntryId(conversationId), ctx);
    entryIds.push(String(latest));
  }
  return { rootId, conversationId, entryIds };
}

async function created(booted: Booted, path: string, body: unknown, status = 201) {
  const res = await call(booted, path, body);
  expect(res).toMatchObject({ status });
  return CreatedThreadResponseSchema.parse(res.json).threadId;
}

function errorCode(json: unknown): string {
  return ApiErrorSchema.parse(json).error.code;
}

describe("POST /threads/:id/fork (W3, FR-7)", () => {
  it("creates a group anchored at the latest entry and records the anchor on the branch", async () => {
    const booted = await boot();
    const { rootId, conversationId, entryIds } = await rootWithEntries(booted);
    const forkId = await created(booted, `/threads/${rootId}/fork`, {
      requestId: "f1",
      title: "Try A",
    });

    const projection = booted.threads.projection();
    const fork = projection.thread(forkId);
    expect(fork?.doc).toMatchObject({
      kind: "fork",
      title: "Try A",
      rootId,
      parentId: rootId,
      anchorEntryId: entryIds[1],
      lifecycle: "active",
      mode: "discuss",
    });
    const forks = await booted.server.harness.snapshot(ForksDocs, conversationId, ctx);
    expect(forks?.groups).toEqual([
      {
        id: fork?.doc.forkGroupId,
        anchorEntryId: entryIds[1],
        branchIds: [forkId],
        state: "open",
        createdAt: expect.any(Number),
      },
    ]);
    expect(projection.forkGroups(rootId)).toEqual(forks?.groups);
    expect(projection.status(rootId)).toEqual({ kind: "waiting", settled: 0, total: 1 });
  });

  it("joins the open group at an older entry and keeps its own anchor (one open group)", async () => {
    const booted = await boot();
    const { rootId, conversationId, entryIds } = await rootWithEntries(booted, 3);
    const first = await created(booted, `/threads/${rootId}/fork`, { requestId: "f1", title: "A" });
    const second = await created(booted, `/threads/${rootId}/fork`, {
      requestId: "f2",
      title: "B",
      anchorEntryId: entryIds[0],
    });

    const forks = await booted.server.harness.snapshot(ForksDocs, conversationId, ctx);
    expect(forks?.groups).toHaveLength(1);
    expect(forks?.groups[0]).toMatchObject({
      anchorEntryId: entryIds[2],
      branchIds: [first, second],
      state: "open",
    });
    const projection = booted.threads.projection();
    expect(projection.thread(second)?.doc.anchorEntryId).toBe(entryIds[0]);
    expect(projection.thread(second)?.doc.forkGroupId).toBe(forks?.groups[0]?.id);
    expect(projection.forkGroup(forks?.groups[0]?.id ?? "")?.parentId).toBe(rootId);
  });

  it("shares the parent's history up to the anchor only", async () => {
    const booted = await boot();
    const { rootId, entryIds } = await rootWithEntries(booted, 3);
    const forkId = await created(booted, `/threads/${rootId}/fork`, {
      requestId: "f1",
      title: "Early",
      anchorEntryId: entryIds[0],
    });
    const fork = await booted.server.harness.conversation(
      await conversationIdOf(booted.server.harness, forkId),
      ctx,
    );
    const view = await fork?.context(ctx);
    const texts = view?.messages.map((message) =>
      message.role === "user" && typeof message.content === "string" ? message.content : "",
    );
    expect(texts).toEqual(["m0"]);
  });

  it("copies the parent's provider session id (shared prompt cache, spike M0.4)", async () => {
    const booted = await boot();
    const { rootId, conversationId } = await rootWithEntries(booted);
    const { harness } = booted.server;
    await harness.commit(async (tx) => {
      const provider = await tx.doc(ProviderDoc, conversationId);
      provider.sessionId = "parent-session";
    }, ctx);
    const forkId = await created(booted, `/threads/${rootId}/fork`, {
      requestId: "f1",
      title: "A",
    });
    const state = await harness.snapshot(ProviderDoc, await conversationIdOf(harness, forkId), ctx);
    expect(state?.sessionId).toBe("parent-session");
  });

  it("a retried requestId returns the same thread and creates nothing new", async () => {
    const booted = await boot();
    const { rootId, conversationId } = await rootWithEntries(booted);
    const body = { requestId: "once", title: "A" };
    const path = `/threads/${rootId}/fork`;
    const [a, b] = await Promise.all([call(booted, path, body), call(booted, path, body)]);
    const again = await created(booted, path, body, 200);

    const ids = [a, b].map((res) => CreatedThreadResponseSchema.parse(res.json).threadId);
    expect(new Set([...ids, again]).size).toBe(1);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const forks = await booted.server.harness.snapshot(ForksDocs, conversationId, ctx);
    expect(forks?.groups[0]?.branchIds).toEqual([again]);
    const projection = booted.threads.projection();
    expect(projection.threads().filter((t) => t.doc.parentId === rootId)).toHaveLength(1);
    expect(await booted.server.harness.snapshot(BranchRequests, "once", ctx)).toEqual({
      threadId: again,
    });
  });

  it("rejects an anchor that is not an entry of the thread, and a thread without entries", async () => {
    const booted = await boot();
    const { rootId } = await rootWithEntries(booted);
    const bad = await call(booted, `/threads/${rootId}/fork`, {
      requestId: "f1",
      title: "A",
      anchorEntryId: "999999",
    });
    expect({ status: bad.status, code: errorCode(bad.json) }).toEqual({
      status: 400,
      code: "bad_request",
    });
    const missing = await call(booted, "/threads/424242/fork", { requestId: "f2", title: "A" });
    expect({ status: missing.status, code: errorCode(missing.json) }).toEqual({
      status: 404,
      code: "not_found",
    });
    const empty = await call(booted, "/roots", {
      requestId: "empty",
      title: "Empty",
      repoPath: repo.path,
    });
    const emptyId = CreateRootResponseSchema.parse(empty.json).root.id;
    const none = await call(booted, `/threads/${emptyId}/fork`, { requestId: "f3", title: "A" });
    expect({ status: none.status, code: errorCode(none.json) }).toEqual({
      status: 409,
      code: "conflict",
    });
  });
});

describe("mode on fork and side quest", () => {
  it("writes the requested mode; without one a fork takes its parent's, a side quest discusses", async () => {
    const booted = await boot();
    const { rootId } = await rootWithEntries(booted);
    const projection = booted.threads.projection();
    const modeOf = (id: string) => projection.thread(id)?.doc.mode;
    const patched = await booted.server.app.request(`${TEST_ORIGIN}/api/threads/${rootId}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${booted.token}`, "content-type": "application/json" },
      body: JSON.stringify({ requestId: "root-build", mode: "build" }),
    });
    expect(patched.status).toBe(200);

    const talked = await created(booted, `/threads/${rootId}/fork`, {
      requestId: "fm1",
      title: "Talk it",
      mode: "discuss",
    });
    const inherited = await created(booted, `/threads/${rootId}/fork`, {
      requestId: "fm2",
      title: "Build it",
    });
    const quest = await created(booted, `/threads/${rootId}/side-quest`, {
      requestId: "sm1",
      title: "Build a check",
      mode: "build",
    });
    const plainQuest = await created(booted, `/threads/${rootId}/side-quest`, {
      requestId: "sm2",
      title: "Ask",
    });
    expect([talked, inherited, quest, plainQuest].map(modeOf)).toEqual([
      "discuss",
      "build",
      "build",
      "discuss",
    ]);

    // A retried request returns the first thread and changes nothing.
    const retried = await call(booted, `/threads/${rootId}/fork`, {
      requestId: "fm1",
      title: "Talk it",
      mode: "build",
    });
    expect(retried.status).toBe(200);
    expect(CreatedThreadResponseSchema.parse(retried.json).threadId).toBe(talked);
    expect(modeOf(talked)).toBe("discuss");
  });
});

// Tree-roles FR-SH1 (I14): a Build branch of a Build node builds on the parent's work, as a plan
// launch does, so it waits on the parent. A Discuss helper under it can talk at once.
describe("Build branches of a Build node depend on it", () => {
  it("adds the parent to dependsOn for a Build fork, side quest or added branch", async () => {
    const booted = await boot();
    const { rootId } = await rootWithEntries(booted);
    const projection = booted.threads.projection();
    const dependsOnOf = (id: string) => projection.thread(id)?.doc.dependsOn;
    const builder = await created(booted, `/threads/${rootId}/fork`, {
      requestId: "sh-build",
      title: "Builder",
      mode: "build",
    });
    // The root is a HEAD, so its Build child depends on nothing, as in a plan launch.
    expect(dependsOnOf(builder)).toEqual([]);

    const fork = await created(booted, `/threads/${builder}/fork`, {
      requestId: "sh-fork",
      title: "Fork",
    });
    const quest = await created(booted, `/threads/${builder}/side-quest`, {
      requestId: "sh-quest",
      title: "Quest",
      mode: "build",
      brief: "Build a check.",
    });
    const added = await created(booted, `/threads/${builder}/branches`, {
      requestId: "sh-added",
      title: "Added",
      brief: "Build more.",
      mode: "build",
    });
    const helper = await created(booted, `/threads/${builder}/side-quest`, {
      requestId: "sh-helper",
      title: "Helper",
      mode: "discuss",
    });
    expect([fork, quest, added, helper].map(dependsOnOf)).toEqual([
      [builder],
      [builder],
      [builder],
      [],
    ]);
  });
});

describe("POST /threads/:id/side-quest (W4)", () => {
  it("creates a fresh draft branch in the open group and asks for its brief", async () => {
    const booted = await boot();
    const { rootId, conversationId } = await rootWithEntries(booted);
    const forkId = await created(booted, `/threads/${rootId}/fork`, {
      requestId: "f1",
      title: "A",
    });
    const questId = await created(booted, `/threads/${rootId}/side-quest`, {
      requestId: "s1",
      title: "Check the API",
      instruction: "Focus on auth",
    });

    const { harness } = booted.server;
    const quest = booted.threads.projection().thread(questId);
    expect(quest?.doc).toMatchObject({
      kind: "side_quest",
      parentId: rootId,
      lifecycle: "draft",
      anchorEntryId: null,
      brief: null,
    });
    const view = await (
      await harness.conversation(quest?.conversationId ?? conversationId, ctx)
    )?.context(ctx);
    expect(view?.messages).toEqual([]);
    // The brief is asked for in the creating commit; the writer (`side-quest-briefs.ts`) takes it
    // from there. This server runs no models, so the writer fails and the brief falls back to the
    // user's words (the model path is in `runs/side-quest-brief.test.ts`).
    await vi.waitFor(() =>
      expect(booted.threads.projection().thread(questId)?.doc.brief).toBe(
        "Goal: Check the API. Focus on auth",
      ),
    );
    expect(await harness.snapshot(SideQuestBriefs, questId, ctx)).toBeUndefined();
    const forks = await harness.snapshot(ForksDocs, conversationId, ctx);
    expect(forks?.groups[0]?.branchIds).toEqual([forkId, questId]);
  });

  it("takes a given brief as is and asks no writer (W13.3)", async () => {
    const booted = await boot();
    const { rootId } = await rootWithEntries(booted);
    const { harness } = booted.server;
    const projection = booted.threads.projection();
    const branches = createBranchService({ harness, projection, context: ctx });
    const result = await branches.sideQuest({
      parentId: rootId,
      requestId: "s-brief",
      title: "Fix it",
      brief: "Fix it\n\nThe whole text.",
    });
    if (result.kind !== "created") throw new Error(`not created: ${result.kind}`);
    await vi.waitFor(() => expect(projection.thread(result.threadId)).toBeDefined());
    expect(projection.thread(result.threadId)?.doc).toMatchObject({
      kind: "side_quest",
      lifecycle: "draft",
      brief: "Fix it\n\nThe whole text.",
    });
    expect(await harness.snapshot(SideQuestBriefs, result.threadId, ctx)).toBeUndefined();
  });
});

describe("POST /threads/:id/branches (Add branch, FR-11)", () => {
  it("adds a draft with the user's brief, mode and sibling dependencies", async () => {
    const booted = await boot();
    const { rootId, conversationId } = await rootWithEntries(booted);
    const first = await created(booted, `/threads/${rootId}/branches`, {
      requestId: "b1",
      title: "Schema",
      brief: "Design the schema",
      mode: "discuss",
    });
    const second = await created(booted, `/threads/${rootId}/branches`, {
      requestId: "b2",
      title: "Build it",
      brief: "Implement the schema",
      mode: "build",
      dependsOn: [first],
    });
    const projection = booted.threads.projection();
    expect(projection.thread(second)?.doc).toMatchObject({
      kind: "side_quest",
      lifecycle: "draft",
      brief: "Implement the schema",
      mode: "build",
      dependsOn: [first],
    });
    expect(projection.status(second)).toEqual({ kind: "waiting_on_sibling" });
    const forks = await booted.server.harness.snapshot(ForksDocs, conversationId, ctx);
    expect(forks?.groups[0]?.branchIds).toEqual([first, second]);
  });

  it("accepts any live thread of the same root, such as the parent (FR-11)", async () => {
    const booted = await boot();
    const { rootId } = await rootWithEntries(booted);
    const branch = await created(booted, `/threads/${rootId}/branches`, {
      requestId: "b1",
      title: "X",
      brief: "x",
      mode: "discuss",
      dependsOn: [rootId],
    });
    expect(booted.threads.projection().thread(branch)?.doc.dependsOn).toEqual([rootId]);
  });

  it("rejects a thread of another root and an unknown id, and creates nothing", async () => {
    const booted = await boot();
    const { rootId } = await rootWithEntries(booted);
    const other = CreateRootResponseSchema.parse(
      (await call(booted, "/roots", { requestId: "s", title: "S", repoPath: repo.path })).json,
    ).root.id;
    for (const dependsOn of [[other], ["424242"]]) {
      const res = await call(booted, `/threads/${rootId}/branches`, {
        requestId: `b-${dependsOn[0]}`,
        title: "X",
        brief: "x",
        mode: "discuss",
        dependsOn,
      });
      expect({ status: res.status, code: errorCode(res.json) }).toEqual({
        status: 400,
        code: "bad_request",
      });
    }
    expect(booted.threads.projection().threads()).toHaveLength(2);
  });
});

describe("addBranch tags, autoStart and planId (W12.2)", () => {
  it("writes the given tags, auto-start and plan; without tags it copies the parent's", async () => {
    const booted = await boot();
    const { rootId } = await rootWithEntries(booted);
    const { harness } = booted.server;
    const projection = booted.threads.projection();
    await harness.commit(async (tx) => {
      const seed = projection.thread(rootId)?.doc;
      if (seed === undefined) throw new Error("no root row");
      (await tx.doc(ThreadDocs, rootId, seed)).tags = ["auth"];
    }, ctx);
    await vi.waitFor(() => expect(projection.thread(rootId)?.doc.tags).toEqual(["auth"]));
    const branches = createBranchService({ harness, projection, context: ctx });
    const add = (requestId: string, extra: object) =>
      branches.addBranch({
        parentId: rootId,
        requestId,
        title: "T",
        brief: "b",
        mode: "build",
        ...extra,
      });

    const launched = await add("l1", { tags: ["db"], autoStart: true, planId: "p1" });
    const plain = await add("l2", {});
    if (launched.kind !== "created" || plain.kind !== "created") throw new Error("not created");
    await vi.waitFor(() => expect(projection.thread(plain.threadId)).toBeDefined());
    expect(projection.thread(launched.threadId)?.doc).toMatchObject({
      tags: ["db"],
      autoStart: true,
      planId: "p1",
    });
    const plainDoc = projection.thread(plain.threadId)?.doc;
    expect(plainDoc?.tags).toEqual(["auth"]);
    expect(plainDoc).not.toHaveProperty("autoStart");
    expect(plainDoc).not.toHaveProperty("planId");
  });
});

describe("addBranch for a split (W10.4)", () => {
  it("creates a split's draft only while that split still runs on its group", async () => {
    const booted = await boot();
    const { rootId, conversationId, entryIds } = await rootWithEntries(booted);
    const { harness } = booted.server;
    const projection = booted.threads.projection();
    const branches = createBranchService({ harness, projection, context: ctx });
    const groupId = await harness.commit(async (tx) => {
      const forks = await tx.doc(ForksDocs, conversationId);
      const group = ensureOpenGroup(forks, {
        parentId: rootId,
        latestEntryId: entryIds.at(-1) ?? "",
        now: 1,
      });
      group.split = { state: "running", requestId: "s1" };
      return group.id;
    }, ctx);
    const draft = (requestId: string, split: { groupId: string; requestId: string }) =>
      branches.addBranch({
        parentId: rootId,
        requestId,
        title: "T",
        brief: "b",
        mode: "build",
        split,
      });

    expect((await draft("d1", { groupId, requestId: "s1" })).kind).toBe("created");
    // Another split's request, or a group that is no longer the open one, creates nothing.
    expect(await draft("d2", { groupId, requestId: "other" })).toEqual({
      kind: "conflict",
      message: "The split was cancelled",
    });
    // Cancel fork lands between `split_threads`' check and the create.
    await harness.commit(async (tx) => {
      const group = (await tx.doc(ForksDocs, conversationId)).groups[0];
      if (group === undefined) return;
      group.state = "cancelled";
      delete group.split;
    }, ctx);
    expect((await draft("d3", { groupId, requestId: "s1" })).kind).toBe("conflict");
    const forks = await harness.snapshot(ForksDocs, conversationId, ctx);
    expect(forks?.groups).toHaveLength(1);
    expect(forks?.groups[0]?.branchIds).toHaveLength(1);
    expect(projection.threads()).toHaveLength(2);
  });
});

async function patch(
  { server, token }: Booted,
  threadId: string,
  body: unknown,
): Promise<{ status: number; json: unknown }> {
  const res = await server.app.request(`${TEST_ORIGIN}/api/threads/${threadId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

describe("PATCH /threads/:id dependsOn (FR-11, W10.2)", () => {
  /** Root R with branches A and B; A1 is A's branch. S is a second root. */
  async function tree(booted: Booted) {
    const { rootId } = await rootWithEntries(booted);
    const branch = (parentId: string, requestId: string) =>
      created(booted, `/threads/${parentId}/branches`, {
        requestId,
        title: requestId,
        brief: requestId,
        mode: "discuss",
      });
    const a = await branch(rootId, "A");
    const b = await branch(rootId, "B");
    const { harness } = booted.server;
    await appendUserMessage({
      harness,
      conversationId: await conversationIdOf(harness, a),
      text: "go",
      timestamp: 2000,
    });
    const a1 = await branch(a, "A1");
    const other = CreateRootResponseSchema.parse(
      (await call(booted, "/roots", { requestId: "s", title: "S", repoPath: repo.path })).json,
    ).root.id;
    return { rootId, a, b, a1, other };
  }

  it("links a non-sibling in the same root, shows it on the row, and unlinks it", async () => {
    const booted = await boot();
    const { b, a1 } = await tree(booted);
    const linked = await patch(booted, b, { requestId: "p1", dependsOn: [a1] });
    expect(linked.status).toBe(200);
    expect(PatchThreadResponseSchema.parse(linked.json).thread).toMatchObject({
      dependsOn: [a1],
      status: { kind: "waiting_on_sibling" },
    });
    expect(booted.threads.projection().thread(b)?.doc.dependsOn).toEqual([a1]);

    const cleared = await patch(booted, b, { requestId: "p2", dependsOn: [] });
    expect(PatchThreadResponseSchema.parse(cleared.json).thread).toMatchObject({
      dependsOn: [],
      status: { kind: "ready" },
    });
  });

  it("refuses itself, a descendant, a cycle, another root and an unknown id", async () => {
    const booted = await boot();
    const { rootId, a, b, a1, other } = await tree(booted);
    expect((await patch(booted, b, { requestId: "p0", dependsOn: [a1] })).status).toBe(200);
    const refused = async (threadId: string, dependsOn: string[]) => {
      const res = await patch(booted, threadId, { requestId: "p", dependsOn });
      return { status: res.status, code: errorCode(res.json) };
    };
    expect(await refused(b, [b])).toEqual({ status: 400, code: "cycle" });
    expect(await refused(a1, [b])).toEqual({ status: 400, code: "cycle" });
    expect(await refused(a, [a1])).toEqual({ status: 400, code: "bad_request" });
    expect(await refused(rootId, [a])).toEqual({ status: 400, code: "bad_request" });
    expect(await refused(b, [other])).toEqual({ status: 400, code: "bad_request" });
    expect(await refused(b, ["424242"])).toEqual({ status: 400, code: "bad_request" });
    const projection = booted.threads.projection();
    expect([a, a1, b, rootId].map((id) => projection.thread(id)?.doc.dependsOn)).toEqual([
      [],
      [],
      [a1],
      [],
    ]);
  });

  it("lets only one of two racing PATCHes that together close a cycle through", async () => {
    const booted = await boot();
    const { a, b } = await tree(booted);
    const results = await Promise.all([
      patch(booted, a, { requestId: "r1", dependsOn: [b] }),
      patch(booted, b, { requestId: "r2", dependsOn: [a] }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  });
});
