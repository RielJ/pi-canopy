/**
 * Question routing in a HEAD-led feature (thread-structure FR-E1, FR-E3, AC-B4) through a real
 * server and Harness on temp SQLite. Needs-you comes from the runs feature, which is not booted
 * here, so the `answer_child` success path reads a stubbed status.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import {
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { AskUserArgs } from "@pi-canopy/shared/threads/ask-user";
import {
  CHILD_QUESTION_ENTRY_KIND,
  PARENT_ANSWER_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature, type ThreadsFeature } from "../feature";
import { appendUserMessage, conversationIdOf, createTestRepo, type TestRepo } from "../testing";
import { ThreadDocs } from "../thread-docs";
import { createEscalation } from "./escalation";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TestRepo;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-escalation-")));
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

let requests = 0;
async function post(booted: Booted, path: string, body: Record<string, unknown>) {
  requests += 1;
  const res = await booted.server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${booted.token}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: `req-${requests}`, ...body }),
  });
  return { status: res.status, json: await res.json() };
}

/** `parentId` gets an entry, then one fork titled `title`; returns the fork's id. */
async function forkOf(booted: Booted, parentId: string, title: string): Promise<string> {
  const { harness } = booted.server;
  const conversationId = await conversationIdOf(harness, parentId);
  await appendUserMessage({ harness, conversationId, text: `${title} start`, timestamp: 1 });
  const created = await post(booted, `/threads/${parentId}/fork`, { title });
  expect(created.status).toBe(201);
  return CreatedThreadResponseSchema.parse(created.json).threadId;
}

/** HEAD > Area (discuss sub-head) > Child; the root is head-led unless `headLed` is false. */
async function feature(booted: Booted, { headLed = true } = {}) {
  const res = await post(booted, "/roots", { title: "Root", repoPath: repo.path });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  const area = await forkOf(booted, rootId, "Area");
  const child = await forkOf(booted, area, "Child");
  const { harness } = booted.server;
  const projection = booted.threads.projection();
  await harness.commit(async (tx) => {
    const root = projection.thread(rootId);
    const areaThread = projection.thread(area);
    if (root === undefined || areaThread === undefined) throw new Error("no threads");
    const row = await tx.doc(ThreadDocs, rootId, root.doc);
    row.featureOf = "driver";
    row.featureBranch = "canopy/feat-x";
    if (headLed) row.lead = "head";
    (await tx.doc(ThreadDocs, area, areaThread.doc)).mode = "discuss";
  }, ctx);
  return { rootId, area, child };
}

/** The tool api a call gets, backed by the Harness. */
function apiOf(harness: Harness) {
  return {
    commit: harness.commit.bind(harness),
    conversation: harness.conversation.bind(harness),
  };
}

async function entriesOfKind(harness: Harness, threadId: string, kind: string) {
  const id: ConversationId = await conversationIdOf(harness, threadId);
  const conversation = await harness.conversation(id, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${id}`);
  const page = await conversation.entries({ order: "ascending" }, 500, undefined, ctx);
  return page.items.filter((entry) => entry.kind === kind);
}

const forParent: AskUserArgs = { question: "Which accent colour?", for: "parent" };

describe("question routing (thread-structure FR-E1, AC-B4)", () => {
  it("posts a for: parent question on the parent once, even when the call reruns", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { area, child } = await feature(booted);
    const escalation = createEscalation({ projection: booted.threads.projection(), context: ctx });
    const ask = () =>
      escalation.routeQuestion({
        threadId: child,
        asked: forParent,
        callId: "call-1",
        api: apiOf(harness),
      });
    await ask();
    await ask();
    const posted = await entriesOfKind(harness, area, CHILD_QUESTION_ENTRY_KIND);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.data).toEqual({
      fromThreadId: child,
      title: "Child",
      summary: "Which accent colour?",
    });
  });

  it("wakes no one for a user question, or outside a head-led feature", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const led = await feature(booted);
    const driverLed = await feature(booted, { headLed: false });
    const escalation = createEscalation({ projection: booted.threads.projection(), context: ctx });
    await escalation.routeQuestion({
      threadId: led.child,
      asked: { question: "May I widen the scope?", for: "user" },
      callId: "call-u",
      api: apiOf(harness),
    });
    await escalation.routeQuestion({
      threadId: driverLed.child,
      asked: forParent,
      callId: "call-d",
      api: apiOf(harness),
    });
    expect(await entriesOfKind(harness, led.area, CHILD_QUESTION_ENTRY_KIND)).toEqual([]);
    expect(await entriesOfKind(harness, driverLed.area, CHILD_QUESTION_ENTRY_KIND)).toEqual([]);
  });

  it("passes a question up: a sub-head asks the HEAD, and the HEAD routes no further", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, area } = await feature(booted);
    const escalation = createEscalation({ projection: booted.threads.projection(), context: ctx });
    await escalation.routeQuestion({
      threadId: area,
      asked: { question: 'Child asks: "Which accent colour?"', for: "parent" },
      callId: "call-up",
      api: apiOf(harness),
    });
    expect(await entriesOfKind(harness, rootId, CHILD_QUESTION_ENTRY_KIND)).toHaveLength(1);
    // The HEAD has no parent: its question goes to you as Needs you, and no entry is posted.
    await escalation.routeQuestion({
      threadId: rootId,
      asked: forParent,
      callId: "call-head",
      api: apiOf(harness),
    });
    expect(await entriesOfKind(harness, rootId, CHILD_QUESTION_ENTRY_KIND)).toHaveLength(1);
  });
});

describe("answer_child (thread-structure FR-E1)", () => {
  it("places the answer on a waiting child, and refuses other threads", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, area, child } = await feature(booted);
    const projection = booted.threads.projection();
    const waiting = new Set([child]);
    const escalation = createEscalation({
      projection: {
        thread: (id) => projection.thread(id),
        status: (id) =>
          waiting.has(id) ? { kind: "needs_you", cause: "ask_user" } : projection.status(id),
      },
      context: ctx,
    });
    const answer = (threadId: string, childId: string) =>
      escalation.answerChild({
        threadId,
        childId,
        answer: "Use the brand teal.",
        callId: "call-a",
        api: apiOf(harness),
      });

    expect(await answer(rootId, child)).toEqual({
      ok: false,
      message: `${child} is not one of your children.`,
    });
    expect(await answer(rootId, area)).toEqual({
      ok: false,
      message: '"Area" is not waiting on a question.',
    });
    expect(await answer(area, child)).toEqual({ ok: true });
    expect(await answer(area, child)).toEqual({ ok: true });
    const answers = await entriesOfKind(harness, child, PARENT_ANSWER_ENTRY_KIND);
    expect(answers).toHaveLength(1);
    expect(answers[0]?.data).toEqual({
      fromThreadId: area,
      title: "Area",
      summary: "Use the brand teal.",
    });
  });
});
