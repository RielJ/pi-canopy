/**
 * Test helpers for HEAD-led feature tests in this folder (thread-structure Milestone B): a real
 * server and Harness on temp SQLite with the threads feature, and a HEAD > Area > Child feature.
 * Call `setUp` in `beforeEach` and `tearDown` in `afterEach`.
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
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature, type ThreadsFeature } from "../feature";
import { appendUserMessage, conversationIdOf, createTestRepo, type TestRepo } from "../testing";
import { ThreadDocs } from "../thread-docs";

const ctx = BACKGROUND_CONTEXT;

export type Booted = { server: CanopyServer; threads: ThreadsFeature; token: string };

export type HeadLedFeature = { rootId: string; area: string; child: string };

export function headLedTesting(prefix: string) {
  let dir = "";
  let repo: TestRepo | undefined;
  const open: CanopyServer[] = [];
  let requests = 0;

  async function setUp(): Promise<void> {
    dir = await realpath(await mkdtemp(join(tmpdir(), `pi-canopy-${prefix}-`)));
    repo = await createTestRepo(join(dir, "repo"));
  }

  async function tearDown(): Promise<void> {
    for (const server of open.splice(0)) await server.close();
    await rm(dir, { recursive: true, force: true });
  }

  async function boot(): Promise<Booted> {
    const threads = createThreadsFeature();
    const server = await bootTestServer({ dir, features: [modelsFeature, threads] });
    open.push(server);
    const { token } = await pair(server);
    return { server, threads, token };
  }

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
    if (created.status !== 201) throw new Error(`fork ${title}: HTTP ${created.status}`);
    return CreatedThreadResponseSchema.parse(created.json).threadId;
  }

  /**
   * Another Build fork of `parentId` at the same anchor, so it joins the group of the fork made
   * last, and its doc gets `doc`'s fields.
   */
  async function addSibling(
    booted: Booted,
    parentId: string,
    title: string,
    doc: Partial<ThreadDoc> = {},
  ): Promise<string> {
    const created = await post(booted, `/threads/${parentId}/fork`, { title });
    if (created.status !== 201) throw new Error(`fork ${title}: HTTP ${created.status}`);
    const id = CreatedThreadResponseSchema.parse(created.json).threadId;
    const thread = booted.threads.projection().thread(id);
    if (thread === undefined) throw new Error(`no thread ${id}`);
    await booted.server.harness.commit(async (tx) => {
      Object.assign(await tx.doc(ThreadDocs, id, thread.doc), { mode: "build", ...doc });
    }, ctx);
    return id;
  }

  /** HEAD > Area (Discuss sub-head) > Child (Build); the root is head-led unless `headLed` is false. */
  async function feature(booted: Booted, { headLed = true } = {}): Promise<HeadLedFeature> {
    if (repo === undefined) throw new Error("call setUp first");
    const res = await post(booted, "/roots", { title: "Root", repoPath: repo.path });
    if (res.status !== 201) throw new Error(`create root: HTTP ${res.status}`);
    const rootId = CreateRootResponseSchema.parse(res.json).root.id;
    const area = await forkOf(booted, rootId, "Area");
    const child = await forkOf(booted, area, "Child");
    const projection = booted.threads.projection();
    await booted.server.harness.commit(async (tx) => {
      const root = projection.thread(rootId);
      const areaThread = projection.thread(area);
      const childThread = projection.thread(child);
      if (root === undefined || areaThread === undefined || childThread === undefined) {
        throw new Error("no threads");
      }
      // A plan-launched Discuss node is a sub-head (tree-roles FR-RL1); without headLed the root
      // is a plain root, so the same shape has no HEAD, sub-head or judge.
      if (headLed) {
        const row = await tx.doc(ThreadDocs, rootId, root.doc);
        row.featureOf = "driver";
        row.featureBranch = "canopy/feat-x";
        row.lead = "head";
      }
      const areaRow = await tx.doc(ThreadDocs, area, areaThread.doc);
      areaRow.mode = "discuss";
      areaRow.planId = "plan-area";
      (await tx.doc(ThreadDocs, child, childThread.doc)).mode = "build";
    }, ctx);
    return { rootId, area, child };
  }

  return { setUp, tearDown, boot, post, forkOf, addSibling, feature };
}

/** The tool api a call gets, backed by the Harness. */
export function apiOf(harness: Harness) {
  return {
    commit: harness.commit.bind(harness),
    conversation: harness.conversation.bind(harness),
  };
}

export async function entriesOfKind(harness: Harness, threadId: string, kind: string) {
  const id: ConversationId = await conversationIdOf(harness, threadId);
  const conversation = await harness.conversation(id, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${id}`);
  const page = await conversation.entries({ order: "ascending" }, 500, undefined, ctx);
  return page.items.filter((entry) => entry.kind === kind);
}

/** Marks `threadId` Done, as finishing its build would. */
export async function complete(booted: Booted, threadId: string): Promise<void> {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  await booted.server.harness.commit(async (tx) => {
    (await tx.doc(ThreadDocs, threadId, thread.doc)).lifecycle = "completed";
  }, ctx);
}
