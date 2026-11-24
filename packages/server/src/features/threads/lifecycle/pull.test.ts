/**
 * Pull summary (W10.2, slice D) through a real server and Harness on temp SQLite, without the runs
 * feature: `POST /threads/:id/pull` appends one `canopy.pulled_summary` entry per source thread,
 * starts no run, and updates `pulledFrom` and `ForkBranchView.pulled`. That the next run sees the
 * summary is tested with a model in `features/runs/runs.test.ts`.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import {
  ApiErrorSchema,
  CreatedThreadResponseSchema,
  CreateRootResponseSchema,
  ListThreadsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { PULLED_SUMMARY_ENTRY_KIND } from "@pi-canopy/shared/threads/transcript-entries";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature, type ThreadsFeature } from "../feature";
import { forkGroupViews } from "../forks/fork-views";
import { appendUserMessage, conversationIdOf, createTestRepo, type TestRepo } from "../testing";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let repo: TestRepo;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-pull-")));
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

async function request(booted: Booted, method: string, path: string, body?: unknown) {
  const res = await booted.server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${booted.token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: await res.json() };
}

let requests = 0;
function rid(): string {
  requests += 1;
  return `pull-req-${requests}`;
}

async function createRoot(booted: Booted, title: string) {
  const res = await request(booted, "POST", "/roots", {
    requestId: rid(),
    title,
    repoPath: repo.path,
  });
  expect(res.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(res.json).root.id;
  const { harness } = booted.server;
  const conversationId = await conversationIdOf(harness, rootId);
  await appendUserMessage({ harness, conversationId, text: "m0", timestamp: 1 });
  return { rootId, conversationId };
}

/**
 * A root with branches A (Done, summary "A decided X") and B (active). Two branches, so the group
 * does not settle and no synthesis input reaches the root.
 */
async function rootWithDoneBranch(booted: Booted) {
  const { rootId, conversationId } = await createRoot(booted, "Root");
  const fork = async (title: string) => {
    const res = await request(booted, "POST", `/threads/${rootId}/fork`, {
      requestId: rid(),
      title,
    });
    expect(res.status).toBe(201);
    return CreatedThreadResponseSchema.parse(res.json).threadId;
  };
  const a = await fork("A");
  const b = await fork("B");
  const done = await request(booted, "POST", `/threads/${a}/complete`, {
    requestId: rid(),
    summary: "A decided X",
  });
  expect(done.status).toBe(200);
  return { rootId, conversationId, a, b };
}

async function entries(harness: Harness, id: ConversationId) {
  const conversation = await harness.conversation(id, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${id}`);
  await conversation.waitForIdle(ctx);
  return (await conversation.entries({ order: "ascending" }, 500, undefined, ctx)).items;
}

async function pulledEntries(harness: Harness, id: ConversationId) {
  return (await entries(harness, id)).filter((entry) => entry.kind === PULLED_SUMMARY_ENTRY_KIND);
}

async function pulledFrom(booted: Booted, threadId: string): Promise<string[] | undefined> {
  const res = await request(booted, "GET", "/threads?archived=true");
  expect(res.status).toBe(200);
  return ListThreadsResponseSchema.parse(res.json).threads.find((t) => t.id === threadId)
    ?.pulledFrom;
}

function errorCode(json: unknown): string {
  return ApiErrorSchema.parse(json).error.code;
}

describe("POST /threads/:id/pull (W10.2)", () => {
  it("appends one pulled_summary entry with the model text, and starts no run", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, conversationId, a } = await rootWithDoneBranch(booted);
    const before = (await entries(harness, conversationId)).length;

    const res = await request(booted, "POST", `/threads/${rootId}/pull`, {
      requestId: rid(),
      fromThreadId: a,
    });
    expect(res).toEqual({ status: 200, json: { ok: true } });

    const after = await entries(harness, conversationId);
    // One new entry, the pulled summary: no run, so no assistant answer or error after it.
    expect(after).toHaveLength(before + 1);
    const pulled = after.at(-1);
    expect(pulled?.kind).toBe(PULLED_SUMMARY_ENTRY_KIND);
    expect(pulled?.data).toEqual({ fromThreadId: a, title: "A", summary: "A decided X" });
    const message = pulled?.model?.[0];
    expect(message?.role).toBe("user");
    expect(JSON.stringify(message?.content)).toContain("A decided X");
  });

  it("is idempotent per source thread, also with a new requestId", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, conversationId, a } = await rootWithDoneBranch(booted);
    const requestId = rid();
    for (const id of [requestId, requestId, rid()]) {
      const res = await request(booted, "POST", `/threads/${rootId}/pull`, {
        requestId: id,
        fromThreadId: a,
      });
      expect(res.status).toBe(200);
    }
    expect(await pulledEntries(harness, conversationId)).toHaveLength(1);
  });

  it("updates pulledFrom on the chat list and pulled on the parent's fork view", async () => {
    const booted = await boot();
    const { rootId, a, b } = await rootWithDoneBranch(booted);
    const pulledOf = () =>
      forkGroupViews(booted.threads.projection(), rootId)
        .flatMap((group) => group.branches)
        .map((branch) => [branch.id, branch.pulled]);
    expect(await pulledFrom(booted, rootId)).toEqual([]);
    expect(pulledOf()).toEqual([
      [a, false],
      [b, false],
    ]);

    await request(booted, "POST", `/threads/${rootId}/pull`, { requestId: rid(), fromThreadId: a });
    expect(await pulledFrom(booted, rootId)).toEqual([a]);
    expect(pulledOf()).toEqual([
      [a, true],
      [b, false],
    ]);
  });

  it("refuses unknown threads (404) and sources that are not Done, itself, or in another root (409)", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { rootId, conversationId, a, b } = await rootWithDoneBranch(booted);
    const other = await createRoot(booted, "Other");
    const pull = (target: string, fromThreadId: string) =>
      request(booted, "POST", `/threads/${target}/pull`, { requestId: rid(), fromThreadId });

    const unknownTarget = await pull("999999", a);
    expect([unknownTarget.status, errorCode(unknownTarget.json)]).toEqual([404, "not_found"]);
    const unknownSource = await pull(rootId, "999999");
    expect([unknownSource.status, errorCode(unknownSource.json)]).toEqual([404, "not_found"]);

    for (const [target, source] of [
      [rootId, b], // active, not Done
      [rootId, rootId], // itself
      [other.rootId, a], // another root
    ] as const) {
      const res = await pull(target, source);
      expect([res.status, errorCode(res.json)]).toEqual([409, "conflict"]);
    }
    expect(await pulledEntries(harness, conversationId)).toEqual([]);
    expect(await pulledEntries(harness, other.conversationId)).toEqual([]);
  });

  it("a sibling branch can pull a Done branch's summary too", async () => {
    const booted = await boot();
    const { harness } = booted.server;
    const { a, b } = await rootWithDoneBranch(booted);
    const res = await request(booted, "POST", `/threads/${b}/pull`, {
      requestId: rid(),
      fromThreadId: a,
    });
    expect(res.status).toBe(200);
    expect(await pulledEntries(harness, await conversationIdOf(harness, b))).toHaveLength(1);
    expect(await pulledFrom(booted, b)).toEqual([a]);
  });
});
