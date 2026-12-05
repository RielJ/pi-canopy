/**
 * Branch lifecycle (spec W6, FR-5, FR-9, FR-16, AC-4) through a real server and Harness on temp
 * SQLite, without the runs feature: `complete` with a summary, `drop`, `cancelFork`, settling, and
 * the synthesis input. The completion turn and `write_summary` run a model, so they are tested in
 * `features/runs/lifecycle-runs.test.ts`.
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
  ROLL_UP_ENTRY_KIND,
  SYNTHESIS_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { GateRecord } from "@pi-canopy/shared/gate/gate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature, type ThreadsFeature } from "../feature";
import {
  CANCELLED_DROP_REASON,
  rollUpHint,
  ROLL_UP_NOT_SUB_HEAD,
  ROLL_UP_OPEN_CHILDREN,
  rollUpInTx,
  settleInTx,
  synthesisRequestId,
} from "./lifecycle";
import { createWriteSummaryTool } from "../write-summary";
import { IDLE_RUNTIME, type ThreadRuntime, type TurnStarter } from "./derive-status";
import { appendUserMessage, conversationIdOf, createTestRepo, type TestRepo } from "../testing";
import { Completions, ForksDocs, ThreadDocs } from "../thread-docs";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TestRepo;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-lifecycle-")));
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

async function shutdown(booted: Booted): Promise<void> {
  await booted.server.close();
  open.splice(open.indexOf(booted.server), 1);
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
  return `req-${requests}`;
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
  const groupId = booted.threads.projection().thread(branchIds[0] ?? "")?.doc.forkGroupId;
  if (titles.length > 0 && (groupId === undefined || groupId === null)) {
    throw new Error("no fork group");
  }
  return { rootId, rootConversation, branchIds, groupId: groupId ?? "" };
}

async function group(harness: Harness, parent: ConversationId, groupId: string) {
  const forks = await harness.snapshot(ForksDocs, parent, ctx);
  return forks?.groups.find((candidate) => candidate.id === groupId);
}

/** A conversation's entries, oldest first, after its runs settle. */
async function settledEntries(harness: Harness, id: ConversationId) {
  const conversation = await harness.conversation(id, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${id}`);
  await conversation.waitForIdle(ctx);
  return (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items;
}

/** User inputs (any entry kind) of a conversation whose text starts with `prefix`. */
async function inputsStartingWith(harness: Harness, id: ConversationId, prefix: string) {
  return (await settledEntries(harness, id)).flatMap((entry: EntryRecord) => {
    const message = entry.model?.[0];
    if (message?.role !== "user") return [];
    const text =
      typeof message.content === "string"
        ? message.content
        : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
    return text.startsWith(prefix) ? [text] : [];
  });
}

const SYNTH = "[Fork settled]";

function errorCode(json: unknown): string {
  return ApiErrorSchema.parse(json).error.code;
}

describe("settling a fork group (FR-9, AC-4)", () => {
  it("completing the last open branch submits exactly one synthesis, even when retried", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootConversation, branchIds, groupId } = await groupOf(booted, ["A", "B"]);
    const [a, b] = branchIds;

    const first = await call(booted, `/threads/${a}/complete`, {
      requestId: rid(),
      summary: "A done",
    });
    expect(first).toEqual({ status: 200, json: { ok: true } });
    expect((await group(harness, rootConversation, groupId))?.state).toBe("open");
    expect(await inputsStartingWith(harness, rootConversation, SYNTH)).toEqual([]);

    await call(booted, `/threads/${b}/drop`, { requestId: rid(), reason: "dead end" });
    const settled = await group(harness, rootConversation, groupId);
    expect(settled).toMatchObject({ state: "settled", settledAt: expect.any(Number) });
    const synthesis = await inputsStartingWith(harness, rootConversation, SYNTH);
    expect(synthesis).toHaveLength(1);
    expect(synthesis[0]).toContain("### A: done\n\nA done");
    expect(synthesis[0]).toContain("### B: dropped (dead end)");
    // The entry carries its own marker, so a client need not match the text (W6.4).
    const marked = (await settledEntries(harness, rootConversation)).filter(
      (entry) => entry.kind === SYNTHESIS_ENTRY_KIND,
    );
    expect(marked.map((entry) => entry.data)).toEqual([{ groupId }]);
    const submission = await harness.commit(
      (tx) => tx.submissionByRequest(rootConversation, synthesisRequestId(groupId)),
      ctx,
    );
    expect(submission).toBeDefined();

    // Retries: the same drop, a completed branch's summary edit, and a settle forced by hand.
    expect((await call(booted, `/threads/${b}/drop`, { requestId: rid() })).status).toBe(200);
    expect(
      (await call(booted, `/threads/${a}/complete`, { requestId: rid(), summary: "A edited" }))
        .status,
    ).toBe(200);
    expect(booted.threads.projection().thread(a ?? "")?.doc.summary).toBe("A edited");
    await reopenAndSettle(booted, rootConversation, groupId);
    expect(await inputsStartingWith(harness, rootConversation, SYNTH)).toHaveLength(1);
  });

  it("does not submit a second synthesis after a restart", async () => {
    const booted = await boot();
    const { rootConversation, branchIds, groupId } = await groupOf(booted, ["A"]);
    const complete = { requestId: "c1", summary: "A done" };
    expect((await call(booted, `/threads/${branchIds[0]}/complete`, complete)).status).toBe(200);
    expect(await inputsStartingWith(booted.server.harness, rootConversation, SYNTH)).toHaveLength(
      1,
    );
    await shutdown(booted);

    const again = await boot();
    await again.threads.projection().ready();
    expect((await call(again, `/threads/${branchIds[0]}/complete`, complete)).status).toBe(200);
    await reopenAndSettle(again, rootConversation, groupId);
    expect(await inputsStartingWith(again.server.harness, rootConversation, SYNTH)).toHaveLength(1);
  });

  it("a failure inside the settle commit leaves the group open with no synthesis; a retry settles once", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootConversation, branchIds, groupId } = await groupOf(booted, ["A"]);
    const projection = booted.threads.projection();
    await call(booted, `/threads/${branchIds[0]}/drop`, { requestId: rid() });
    // Undo the settle by hand, then settle again with a parent whose submit fails: the crash
    // point between marking the group settled and submitting the synthesis.
    await harness.commit(async (tx) => {
      const forks = await tx.doc(ForksDocs, rootConversation);
      const found = forks.groups.find((candidate) => candidate.id === groupId);
      if (found !== undefined) found.state = "open";
    }, ctx);
    const failing = {
      id: rootConversation,
      submit: () => Promise.reject(new Error("crash before submit")),
    };
    await expect(
      harness.commit(
        (tx) =>
          settleInTx(tx, {
            parent: failing,
            groupId,
            known: (id) => projection.thread(id),
            now: 5,
          }),
        ctx,
      ),
    ).rejects.toThrow("crash before submit");
    expect((await group(harness, rootConversation, groupId))?.state).toBe("open");

    await reopenAndSettle(booted, rootConversation, groupId, false);
    expect((await group(harness, rootConversation, groupId))?.state).toBe("settled");
    expect(await inputsStartingWith(harness, rootConversation, SYNTH)).toHaveLength(1);
  });

  it("never settles an empty group", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootConversation } = await groupOf(booted, []);
    await harness.commit(async (tx) => {
      const forks = await tx.doc(ForksDocs, rootConversation);
      forks.groups.push({
        id: "empty",
        anchorEntryId: "1",
        branchIds: [],
        state: "open",
        createdAt: 1,
      });
    }, ctx);
    const parent = await harness.conversation(rootConversation, ctx);
    if (parent === undefined) throw new Error("no parent");
    const projection = booted.threads.projection();
    const settled = await harness.commit(
      (tx) =>
        settleInTx(tx, { parent, groupId: "empty", known: (id) => projection.thread(id), now: 1 }),
      ctx,
    );
    expect(settled).toBe(false);
    expect((await group(harness, rootConversation, "empty"))?.state).toBe("open");
    expect(await inputsStartingWith(harness, rootConversation, SYNTH)).toEqual([]);
  });
});

/**
 * Mark the group open again (as a crash before the settle commit would leave it, when `reopen`)
 * and settle it through a real parent handle. Durable finds the earlier synthesis by its request
 * id, so no second input appears.
 */
async function reopenAndSettle(
  booted: Booted,
  parentId: ConversationId,
  groupId: string,
  reopen = true,
): Promise<void> {
  const { harness } = booted.server;
  const projection = booted.threads.projection();
  const parent = await harness.conversation(parentId, ctx);
  if (parent === undefined) throw new Error("no parent");
  await harness.commit(async (tx) => {
    if (reopen) {
      const forks = await tx.doc(ForksDocs, parentId);
      const found = forks.groups.find((candidate) => candidate.id === groupId);
      if (found !== undefined) found.state = "open";
    }
    expect(
      await settleInTx(tx, { parent, groupId, known: (id) => projection.thread(id), now: 9 }),
    ).toBe(true);
  }, ctx);
}

describe("fork groups in a feature root (FR-I9)", () => {
  it("a head-led HEAD (lead: head) gets one synthesis turn per group settle, none per Done (AC-B3)", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds, groupId } = await groupOf(booted, ["A", "B"]);
    const [a, b] = branchIds;
    const root = booted.threads.projection().thread(rootId);
    if (root === undefined || a === undefined || b === undefined) throw new Error("no root");
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, rootId, root.doc);
      row.featureOf = "driver";
      row.featureBranch = "canopy/feat-x";
      row.lead = "head";
    }, ctx);

    expect(
      (await call(booted, `/threads/${a}/complete`, { requestId: rid(), summary: "A" })).status,
    ).toBe(200);
    expect(await inputsStartingWith(harness, rootConversation, SYNTH)).toEqual([]);
    expect(
      (await call(booted, `/threads/${b}/complete`, { requestId: rid(), summary: "B" })).status,
    ).toBe(200);
    expect((await group(harness, rootConversation, groupId))?.state).toBe("settled");
    const inputs = await inputsStartingWith(harness, rootConversation, SYNTH);
    expect(inputs).toHaveLength(1);
    // reopen_child takes a thread id: the settle input names each branch's, so the HEAD can judge.
    expect(inputs[0]).toContain(`### A (id ${a}): done`);
    expect(inputs[0]).toContain(`### B (id ${b}): done`);
  });

  it("a head-led sub-head gets one settle turn; its roll-up waits for the HEAD's tree-done turn (AC-B3, K7)", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds } = await groupOf(booted, ["Area", "Build"]);
    const [area, build] = branchIds;
    const projection = booted.threads.projection();
    const root = projection.thread(rootId);
    const areaThread = area === undefined ? undefined : projection.thread(area);
    if (root === undefined || areaThread === undefined || build === undefined) {
      throw new Error("no root");
    }
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, rootId, root.doc);
      row.featureOf = "driver";
      row.featureBranch = "canopy/feat-x";
      row.lead = "head";
      row.handoff = { goal: "Dark mode", acceptanceBar: "AA contrast in both themes." };
      const areaRow = await tx.doc(ThreadDocs, areaThread.id, areaThread.doc);
      areaRow.mode = "discuss";
      areaRow.planId = "plan-area";
    }, ctx);
    const deps = {
      known: (id: string) => booted.threads.projection().thread(id),
      writeSummaryTool: createWriteSummaryTool(() => async () => ({ ok: true }) as const),
      treeOf: () => [],
      now: 50,
    };
    const head = await harness.conversation(rootConversation, ctx);
    if (head === undefined) throw new Error("no HEAD conversation");
    const rollUp = (summary: string) =>
      harness.commit(
        (tx) => rollUpInTx(tx, { threadId: areaThread.id, parent: head, deps, summary }),
        ctx,
      );

    // The sub-head's own child.
    const areaConversation = await conversationIdOf(harness, areaThread.id);
    await appendUserMessage({
      harness,
      conversationId: areaConversation,
      text: "a0",
      timestamp: 2,
    });
    const child = await call(booted, `/threads/${areaThread.id}/fork`, {
      requestId: rid(),
      title: "Child",
    });
    expect(child.status).toBe(201);
    const childId = CreatedThreadResponseSchema.parse(child.json).threadId;
    expect(await rollUp("too early")).toEqual({
      kind: "conflict",
      message: ROLL_UP_OPEN_CHILDREN,
    });

    const done = { requestId: rid(), summary: "Child done" };
    expect((await call(booted, `/threads/${childId}/complete`, done)).status).toBe(200);
    const settle = await inputsStartingWith(harness, areaConversation, SYNTH);
    expect(settle).toHaveLength(1);
    // Tree-roles I11: the root has a handoff doc, so the sub-head checks the acceptance bar.
    expect(settle[0]).toContain(rollUpHint(true));
    expect(settle[0]).toContain("your area's acceptance bar");

    expect(await rollUp("Area result")).toEqual({ kind: "changed" });
    expect(await rollUp("Area result")).toEqual({ kind: "unchanged" });
    expect(booted.threads.projection().thread(areaThread.id)?.doc.lifecycle).toBe("completed");
    // K7: Build is still running, so the roll-up is queued: no HEAD input yet.
    const headEntries = await settledEntries(harness, rootConversation);
    expect(headEntries.filter((entry) => entry.kind === ROLL_UP_ENTRY_KIND)).toEqual([]);
    expect(await inputsStartingWith(harness, rootConversation, "[Roll-up] Area")).toEqual([]);
    expect(await inputsStartingWith(harness, rootConversation, SYNTH)).toEqual([]);

    // Build finishes the tree: the HEAD's one synthesis carries the queued roll-up.
    const built = { requestId: rid(), summary: "Build done" };
    expect((await call(booted, `/threads/${build}/complete`, built)).status).toBe(200);
    const synth = await inputsStartingWith(harness, rootConversation, SYNTH);
    expect(synth).toHaveLength(1);
    expect(synth[0]).toContain("Every node of your tree is finished");
    expect(synth[0]).toContain("### Roll-up: Area");
    expect(synth[0]).toContain("Area result");
  });

  it("refuses roll_up outside a head-led feature", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootConversation, branchIds } = await groupOf(booted, ["Area"]);
    const [area] = branchIds;
    if (area === undefined) throw new Error("no branch");
    const deps = {
      known: (id: string) => booted.threads.projection().thread(id),
      writeSummaryTool: createWriteSummaryTool(() => async () => ({ ok: true }) as const),
      treeOf: () => [],
      now: 50,
    };
    const head = await harness.conversation(rootConversation, ctx);
    if (head === undefined) throw new Error("no HEAD conversation");
    const outcome = await harness.commit(
      (tx) => rollUpInTx(tx, { threadId: area, parent: head, deps, summary: "x" }),
      ctx,
    );
    expect(outcome).toEqual({ kind: "conflict", message: ROLL_UP_NOT_SUB_HEAD });
  });

  it("a legacy open group on the Improve root's HEAD settles silently", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds, groupId } = await groupOf(booted, ["Driver"]);
    const [driver] = branchIds;
    const root = booted.threads.projection().thread(rootId);
    if (root === undefined || driver === undefined) throw new Error("no root");
    await harness.commit(async (tx) => {
      (await tx.doc(ThreadDocs, rootId, root.doc)).system = "improve";
    }, ctx);
    const before = (await settledEntries(harness, rootConversation)).length;

    const done = { requestId: rid(), summary: "Driver done" };
    expect((await call(booted, `/threads/${driver}/complete`, done)).status).toBe(200);
    expect((await group(harness, rootConversation, groupId))?.state).toBe("settled");
    expect(await inputsStartingWith(harness, rootConversation, SYNTH)).toEqual([]);
    expect(await settledEntries(harness, rootConversation)).toHaveLength(before);
  });

  // F43: a feature root has both fields (isFeatureRoot); one alone is a plain HEAD.
  it.each([
    ["featureBranch", { featureBranch: "canopy/feat-x" }],
    ["featureOf", { featureOf: "driver" }],
  ] as const)("a HEAD with only %s keeps the synthesis turn", async (_field, fields) => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds } = await groupOf(booted, ["Node"]);
    const [node] = branchIds;
    const root = booted.threads.projection().thread(rootId);
    if (root === undefined || node === undefined) throw new Error("no root");
    await harness.commit(async (tx) => {
      Object.assign(await tx.doc(ThreadDocs, rootId, root.doc), fields);
    }, ctx);

    const done = { requestId: rid(), summary: "Node done" };
    expect((await call(booted, `/threads/${node}/complete`, done)).status).toBe(200);
    expect(await inputsStartingWith(harness, rootConversation, SYNTH)).toHaveLength(1);
  });
});

describe("POST /forks/:groupId/cancel (W6.3)", () => {
  it("drops only the branches that have not settled and sends no synthesis", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootConversation, branchIds, groupId } = await groupOf(booted, ["A", "B", "C"]);
    const [a, b, c] = branchIds;
    await call(booted, `/threads/${a}/complete`, { requestId: rid(), summary: "A done" });
    await call(booted, `/threads/${b}/drop`, { requestId: rid(), reason: "mine" });

    const res = await call(booted, `/forks/${groupId}/cancel`, { requestId: "x1" });
    expect(res).toEqual({ status: 200, json: { ok: true } });
    const projection = booted.threads.projection();
    expect(projection.thread(a ?? "")?.doc).toMatchObject({
      lifecycle: "completed",
      summary: "A done",
    });
    expect(projection.thread(b ?? "")?.doc).toMatchObject({
      lifecycle: "dropped",
      dropReason: "mine",
    });
    expect(projection.thread(c ?? "")?.doc).toMatchObject({
      lifecycle: "dropped",
      dropReason: CANCELLED_DROP_REASON,
    });
    expect((await group(harness, rootConversation, groupId))?.state).toBe("cancelled");
    expect(await inputsStartingWith(harness, rootConversation, SYNTH)).toEqual([]);

    expect((await call(booted, `/forks/${groupId}/cancel`, { requestId: "x1" })).status).toBe(200);
    const unknown = await call(booted, "/forks/nope/cancel", { requestId: "x2" });
    expect(unknown.status).toBe(404);
    expect(errorCode(unknown.json)).toBe("not_found");
  });

  it("refuses to cancel a settled group", async () => {
    const booted = await boot();
    const { branchIds, groupId } = await groupOf(booted, ["A"]);
    await call(booted, `/threads/${branchIds[0]}/drop`, { requestId: rid() });
    const res = await call(booted, `/forks/${groupId}/cancel`, { requestId: rid() });
    expect(res.status).toBe(409);
    expect(errorCode(res.json)).toBe("conflict");
  });
});

describe("POST /threads/:id/drop and /complete (W6.1, W6.2)", () => {
  it("drops with a reason, is idempotent, and refuses a completed branch", async () => {
    const booted = await boot();
    const { branchIds } = await groupOf(booted, ["A", "B"]);
    const [a, b] = branchIds;
    expect(
      (await call(booted, `/threads/${a}/drop`, { requestId: rid(), reason: "no" })).status,
    ).toBe(200);
    expect(booted.threads.projection().thread(a ?? "")?.doc).toMatchObject({
      lifecycle: "dropped",
      dropReason: "no",
    });
    expect((await call(booted, `/threads/${a}/drop`, { requestId: rid() })).status).toBe(200);
    expect(booted.threads.projection().thread(a ?? "")?.doc.dropReason).toBe("no");

    await call(booted, `/threads/${b}/complete`, { requestId: rid(), summary: "B" });
    const refused = await call(booted, `/threads/${b}/drop`, { requestId: rid() });
    expect(refused.status).toBe(409);
    const completeDropped = await call(booted, `/threads/${a}/complete`, {
      requestId: rid(),
      summary: "late",
    });
    expect(completeDropped.status).toBe(409);
    expect((await call(booted, "/threads/999/drop", { requestId: rid() })).status).toBe(404);
  });

  it("starting a completion turn records it once per requestId and refuses a non-active branch", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { branchIds } = await groupOf(booted, ["A", "B"]);
    const [a, b] = branchIds;
    expect((await call(booted, `/threads/${a}/complete`, { requestId: "c1" })).status).toBe(200);
    expect((await call(booted, `/threads/${a}/complete`, { requestId: "c1" })).status).toBe(200);
    // This server runs no models, so the turn ends `no_model` without `write_summary` and the
    // completion fails (§12.3); the request is recorded once either way.
    await vi.waitFor(async () =>
      expect(await harness.snapshot(Completions, ctx)).toEqual({
        active: {},
        failed: {
          [a ?? ""]: { requestId: "c1", error: "The completion turn ended: no_model" },
        },
      }),
    );
    expect((await call(booted, `/threads/${a}/complete`, { requestId: "c1" })).status).toBe(200);
    const branch = booted.threads.projection().thread(a ?? "");
    if (branch === undefined) throw new Error("no branch");
    const prompts = await inputsStartingWith(harness, branch.conversationId, "[Complete branch]");
    expect(prompts).toHaveLength(1);

    // Dropping ends the completion turn and clears its failure.
    await call(booted, `/threads/${a}/drop`, { requestId: rid() });
    expect(await harness.snapshot(Completions, ctx)).toEqual({ active: {}, failed: {} });

    await call(booted, `/threads/${b}/complete`, { requestId: rid(), summary: "B" });
    expect((await call(booted, `/threads/${b}/complete`, { requestId: rid() })).status).toBe(409);
  });

  it("tells a parent's completion turn where each child stands now", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds } = await groupOf(booted, ["A", "B", "C"]);
    const [a, b] = branchIds;
    await call(booted, `/threads/${a}/complete`, { requestId: rid(), summary: "A shipped." });
    await call(booted, `/threads/${b}/drop`, { requestId: rid() });

    expect((await call(booted, `/threads/${rootId}/complete`, { requestId: rid() })).status).toBe(
      200,
    );
    const [prompt] = await inputsStartingWith(harness, rootConversation, "[Complete branch]");
    expect(prompt).toContain("Your child nodes now: A: Done; B: dropped; C: not Done.");
  });
});

/** A gate record for tree workflow K4: `pass`, or a `fail` handed to the parent. */
function gateOf(result: "pass" | "fail"): GateRecord {
  return {
    result,
    requestId: "launch-1",
    failures: result === "pass" ? 0 : 3,
    toParent: result !== "pass",
    failed:
      result === "pass"
        ? []
        : [{ command: "pnpm test", outcome: "fail", exitCode: 1, head: "boom", logPath: "x.log" }],
    filesOutsideOwns: [],
    manual: 0,
    at: 1,
  };
}

/** Marks `rootId` a head-led feature root and stores `gates` on the given threads. */
async function headLed(
  booted: Booted,
  rootId: string,
  gates: Record<string, GateRecord> = {},
  discuss: readonly string[] = [],
) {
  const { harness } = booted.server;
  const projection = booted.threads.projection();
  await harness.commit(async (tx) => {
    const root = projection.thread(rootId);
    if (root === undefined) throw new Error("no root");
    const row = await tx.doc(ThreadDocs, rootId, root.doc);
    row.featureOf = "driver";
    row.featureBranch = "canopy/feat-x";
    row.lead = "head";
    for (const id of discuss) {
      const thread = projection.thread(id);
      if (thread === undefined) continue;
      const discussRow = await tx.doc(ThreadDocs, id, thread.doc);
      discussRow.mode = "discuss";
      discussRow.planId = "plan-area";
    }
    for (const [id, gate] of Object.entries(gates)) {
      const thread = projection.thread(id);
      if (thread !== undefined) (await tx.doc(ThreadDocs, id, thread.doc)).gate = gate;
    }
  }, ctx);
}

/**
 * A HEAD-led tree for the sub-head turn-cause tests: HEAD → sub-head "Area" (discuss) → two
 * passing Build children, plus a sibling Build branch "Other" so the HEAD's group stays open.
 * `runtimes` stands in for the run tracker, which this server does not boot.
 */
async function subHeadTree(booted: Booted) {
  const { harness } = booted.server;
  const runtimes = new Map<string, ThreadRuntime>();
  const projection = booted.threads.projection();
  projection.setRuntimeSource((id) => runtimes.get(id) ?? IDLE_RUNTIME);
  const { rootId, branchIds } = await groupOf(booted, ["Area", "Other"]);
  const [area] = branchIds;
  if (area === undefined) throw new Error("no area");
  await headLed(booted, rootId, {}, [area]);
  await appendUserMessage({
    harness,
    conversationId: await conversationIdOf(harness, area),
    text: "a0",
    timestamp: 2,
  });
  const childIds: string[] = [];
  for (const title of ["One", "Two"]) {
    const created = await call(booted, `/threads/${area}/fork`, { requestId: rid(), title });
    childIds.push(CreatedThreadResponseSchema.parse(created.json).threadId);
  }
  await headLed(booted, rootId, Object.fromEntries(childIds.map((id) => [id, gateOf("pass")])));
  await harness.commit(async (tx) => {
    for (const id of childIds) {
      const thread = projection.thread(id);
      if (thread !== undefined) (await tx.doc(ThreadDocs, id, thread.doc)).mode = "build";
    }
  }, ctx);
  /** The sub-head is mid-turn, which holds off any roll-up. */
  const startTurn = () => {
    runtimes.set(area, { ...IDLE_RUNTIME, run: "active", turnStartedBy: "node" });
    projection.runtimeChanged(area);
  };
  /** The sub-head's last turn ended on a text answer, started by `starter`, or on `ask_user`. */
  const endTurn = (needsYou: ThreadRuntime["needsYou"], turnStartedBy: TurnStarter) => {
    runtimes.set(area, { ...IDLE_RUNTIME, needsYou, turnStartedBy });
    projection.runtimeChanged(area);
  };
  const completeChildren = async () => {
    for (const id of childIds) {
      expect(
        (await call(booted, `/threads/${id}/complete`, { requestId: rid(), summary: `${id}.` }))
          .status,
      ).toBe(200);
    }
  };
  /**
   * The roll-up watcher runs a pass per projection change. Completing "Other" changes the
   * projection after everything else, so once it is Done each earlier pass has had its turn.
   */
  const settleOther = async () => {
    const other = branchIds[1];
    if (other === undefined) throw new Error("no other");
    expect(
      (await call(booted, `/threads/${other}/complete`, { requestId: rid(), summary: "x." }))
        .status,
    ).toBe(200);
  };
  return { projection, rootId, area, startTurn, endTurn, completeChildren, settleOther };
}

describe("a sub-head whose turn a node started still rolls up", () => {
  it("answered a child's question in text: rolls up once its children are Done", async () => {
    const booted = await boot();
    const tree = await subHeadTree(booted);
    expect(tree.projection.status(tree.rootId)).toEqual({
      kind: "waiting",
      settled: 0,
      total: 2,
    });
    // A child asked; the sub-head answered in text. The server sent that input, not you.
    tree.endTurn("turn_finished", "node");
    await tree.completeChildren();
    await vi.waitFor(() => {
      expect(tree.projection.thread(tree.area)?.doc.lifecycle).toBe("completed");
    });
    expect(tree.projection.thread(tree.area)?.doc.rolledUp).toBe("server");
    // The HEAD's group settles by one: the sub-head; "Other" is still open.
    expect(tree.projection.status(tree.rootId)).toEqual({
      kind: "waiting",
      settled: 1,
      total: 2,
    });
  });

  it("answered your message in text: stays Needs you and does not roll up", async () => {
    const booted = await boot();
    const tree = await subHeadTree(booted);
    tree.endTurn("turn_finished", "you");
    await tree.completeChildren();
    await tree.settleOther();
    expect(tree.projection.status(tree.area)).toEqual({
      kind: "needs_you",
      cause: "turn_finished",
    });
    expect(tree.projection.thread(tree.area)?.doc.lifecycle).toBe("active");
  });

  it("called ask_user after its children settled: stays Needs you and does not roll up", async () => {
    const booted = await boot();
    const tree = await subHeadTree(booted);
    // Its children settle while it runs; that turn then ends on ask_user.
    tree.startTurn();
    await tree.completeChildren();
    tree.endTurn("ask_user", "node");
    await tree.settleOther();
    expect(tree.projection.status(tree.area)).toEqual({
      kind: "needs_you",
      cause: "ask_user",
    });
    expect(tree.projection.thread(tree.area)?.doc.lifecycle).toBe("active");
  });
});

describe("tree workflow K5 and K6: the parent runs only for nodes that need it", () => {
  it("K5: when every gate passed, the settle lists no node; tree done still wakes the HEAD", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds, groupId } = await groupOf(booted, ["A", "B"]);
    const [a, b] = branchIds;
    if (a === undefined || b === undefined) throw new Error("no branches");
    await headLed(booted, rootId, { [a]: gateOf("pass"), [b]: gateOf("pass") });

    for (const id of [a, b]) {
      expect(
        (await call(booted, `/threads/${id}/complete`, { requestId: rid(), summary: id })).status,
      ).toBe(200);
    }
    expect((await group(harness, rootConversation, groupId))?.state).toBe("settled");
    // The tree finished, so the HEAD gets its one tree-done input, with no node listed.
    const inputs = await inputsStartingWith(harness, rootConversation, SYNTH);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).not.toContain("###");
    expect(inputs[0]).toContain("2 other branches passed their code gate");
  });

  it("K5: with mixed results the settle lists only the nodes that need the parent", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds } = await groupOf(booted, ["A", "B", "C"]);
    const [a, b, c] = branchIds;
    if (a === undefined || b === undefined || c === undefined) throw new Error("no branches");
    // C has no gate (a hand-made thread): it needs the parent too.
    await headLed(booted, rootId, { [a]: gateOf("pass"), [b]: gateOf("fail") });

    for (const id of [a, b, c]) {
      expect(
        (await call(booted, `/threads/${id}/complete`, { requestId: rid(), summary: id })).status,
      ).toBe(200);
    }
    const inputs = await inputsStartingWith(harness, rootConversation, SYNTH);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).not.toContain(`### A (id ${a})`);
    expect(inputs[0]).toContain(`### B (id ${b}): done`);
    expect(inputs[0]).toContain(`### C (id ${c}): done`);
    expect(inputs[0]).toContain("1 other branch passed its code gate and needs nothing from you.");
  });

  it("K6: a sub-head whose children all passed is rolled up by the server, with no sub-head turn", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, rootConversation, branchIds } = await groupOf(booted, ["Area", "Build"]);
    const [area] = branchIds;
    if (area === undefined) throw new Error("no area");
    await headLed(booted, rootId, {}, [area]);
    const areaConversation = await conversationIdOf(harness, area);
    await appendUserMessage({
      harness,
      conversationId: areaConversation,
      text: "a0",
      timestamp: 2,
    });
    const childIds: string[] = [];
    for (const title of ["One", "Two"]) {
      const created = await call(booted, `/threads/${area}/fork`, { requestId: rid(), title });
      expect(created.status).toBe(201);
      childIds.push(CreatedThreadResponseSchema.parse(created.json).threadId);
    }
    await headLed(booted, rootId, Object.fromEntries(childIds.map((id) => [id, gateOf("pass")])));

    for (const id of childIds) {
      const summary = `${id} done. More words.`;
      expect(
        (await call(booted, `/threads/${id}/complete`, { requestId: rid(), summary })).status,
      ).toBe(200);
    }
    await vi.waitFor(() => {
      expect(booted.threads.projection().thread(area)?.doc.lifecycle).toBe("completed");
    });
    const row = booted.threads.projection().thread(area)?.doc;
    expect(row?.rolledUp).toBe("server");
    expect(row?.summary).toContain("2 of 2 nodes done, every code gate passed");
    expect(row?.summary).toContain(`- One: ${childIds[0]} done.`);
    // No settle turn for the sub-head; the roll-up waits for tree done (K7).
    expect(await inputsStartingWith(harness, areaConversation, SYNTH)).toEqual([]);
    expect(await inputsStartingWith(harness, rootConversation, "[Roll-up] Area")).toEqual([]);
  });

  it("K6: a plan-launched sub-head (a side quest, not a fork) is rolled up by the server too", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, branchIds } = await groupOf(booted, ["Area", "Build"]);
    const [area] = branchIds;
    if (area === undefined) throw new Error("no area");
    await headLed(booted, rootId, {}, [area]);
    const projection = booted.threads.projection();
    // A launched plan creates its nodes with `addBranch`, which writes `side_quest`.
    await harness.commit(async (tx) => {
      const thread = projection.thread(area);
      if (thread !== undefined) (await tx.doc(ThreadDocs, area, thread.doc)).kind = "side_quest";
    }, ctx);
    await appendUserMessage({
      harness,
      conversationId: await conversationIdOf(harness, area),
      text: "a0",
      timestamp: 2,
    });
    const created = await call(booted, `/threads/${area}/fork`, { requestId: rid(), title: "One" });
    const child = CreatedThreadResponseSchema.parse(created.json).threadId;
    await headLed(booted, rootId, { [child]: gateOf("pass") });

    expect(
      (await call(booted, `/threads/${child}/complete`, { requestId: rid(), summary: "x." }))
        .status,
    ).toBe(200);
    await vi.waitFor(() => {
      expect(projection.thread(area)?.doc.lifecycle).toBe("completed");
    });
    expect(projection.thread(area)?.doc.rolledUp).toBe("server");
  });

  it("K8b: two Build children get an area review before the roll-up; a failed review is noted", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, branchIds } = await groupOf(booted, ["Area", "Build"]);
    const [area] = branchIds;
    if (area === undefined) throw new Error("no area");
    await headLed(booted, rootId, {}, [area]);
    const areaConversation = await conversationIdOf(harness, area);
    await appendUserMessage({
      harness,
      conversationId: areaConversation,
      text: "a0",
      timestamp: 2,
    });
    const childIds: string[] = [];
    for (const title of ["One", "Two"]) {
      const created = await call(booted, `/threads/${area}/fork`, { requestId: rid(), title });
      childIds.push(CreatedThreadResponseSchema.parse(created.json).threadId);
    }
    await headLed(booted, rootId, Object.fromEntries(childIds.map((id) => [id, gateOf("pass")])));
    const projection = booted.threads.projection();
    await harness.commit(async (tx) => {
      for (const id of childIds) {
        const thread = projection.thread(id);
        if (thread !== undefined) (await tx.doc(ThreadDocs, id, thread.doc)).mode = "build";
      }
    }, ctx);

    for (const id of childIds) {
      const summary = `${id} done.`;
      expect(
        (await call(booted, `/threads/${id}/complete`, { requestId: rid(), summary })).status,
      ).toBe(200);
    }
    await vi.waitFor(() => {
      expect(projection.thread(area)?.doc.lifecycle).toBe("completed");
    });
    const row = projection.thread(area)?.doc;
    expect(row?.rolledUp).toBe("server");
    // The test server has no reviewer model, so the review records `error` and the roll-up says so.
    expect(row?.areaReview).toMatchObject({
      verdict: "error",
      signature: childIds.map((id) => `${id}:-`).join(","),
    });
    expect(row?.summary).toContain("The area review did not run");
  });

  it("K6: a sub-head with a child that needs it keeps its settle turn and is not rolled up", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, branchIds } = await groupOf(booted, ["Area", "Build"]);
    const [area] = branchIds;
    if (area === undefined) throw new Error("no area");
    await headLed(booted, rootId, {}, [area]);
    const areaConversation = await conversationIdOf(harness, area);
    await appendUserMessage({
      harness,
      conversationId: areaConversation,
      text: "a0",
      timestamp: 2,
    });
    const created = await call(booted, `/threads/${area}/fork`, { requestId: rid(), title: "One" });
    const child = CreatedThreadResponseSchema.parse(created.json).threadId;
    await headLed(booted, rootId, { [child]: gateOf("fail") });

    expect(
      (await call(booted, `/threads/${child}/complete`, { requestId: rid(), summary: "x" })).status,
    ).toBe(200);
    const settle = await inputsStartingWith(harness, areaConversation, SYNTH);
    expect(settle).toHaveLength(1);
    // Tree-roles I11: no handoff doc on the root, so no acceptance bar to name.
    expect(settle[0]).toContain(rollUpHint(false));
    expect(settle[0]).not.toContain("acceptance bar");
    expect(booted.threads.projection().thread(area)?.doc.lifecycle).toBe("active");
  });
});
