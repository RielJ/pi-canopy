/**
 * `GET /threads/:id/entries` through a real server and Harness on temp SQLite, with the scripted
 * faux provider: paging, inclusive bounds, fork-aware history, and the 404 and 400 refusals.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  ApiErrorSchema,
  CreatedThreadResponseSchema,
  ListEntriesQuerySchema,
  ListEntriesResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  answer,
  createScriptedProvider,
  type ScriptedProvider,
} from "@/lib/durable/testing/scripted-provider";
import {
  bootSyncServer,
  callApi,
  createRoot,
  nextRequestId,
  sendMessage,
  type SyncServer,
} from "./testing/sync-server";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { readThreadEntries } from "./thread-entries";

const ctx = BACKGROUND_CONTEXT;
/** What these tests read of a relayed `EntryRecord`. */
const EntryShape = z.object({ id: z.number(), conversationId: z.number(), kind: z.string() });
let dir: string;
let provider: ScriptedProvider;
const servers: SyncServer[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-entries-"));
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const booted of servers.splice(0)) await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

async function boot(): Promise<SyncServer> {
  const booted = await bootSyncServer({ dir, provider: provider.provider });
  servers.push(booted);
  return booted;
}

async function conversationOf(booted: SyncServer, threadId: string) {
  const thread = booted.threads.projection().thread(threadId);
  if (thread === undefined) throw new Error(`no thread ${threadId}`);
  const conversation = await booted.server.harness.conversation(thread.conversationId, ctx);
  if (conversation === undefined) throw new Error(`no conversation ${threadId}`);
  return conversation;
}

/** Every entry id of the thread's history, oldest first, read from Durable directly. */
async function allIds(booted: SyncServer, threadId: string): Promise<number[]> {
  const conversation = await conversationOf(booted, threadId);
  const page = await conversation.entries({ order: "ascending" }, 1000, undefined, ctx);
  expect(page.next).toBeUndefined();
  return page.items.map((entry) => entry.id);
}

/** A root that answered `turns` messages, so its history has several entries. */
async function answeredRoot(booted: SyncServer, turns: number): Promise<string> {
  const rootId = await createRoot(booted, "Entries root");
  for (let turn = 0; turn < turns; turn += 1) {
    provider.enqueue(answer(`answer ${turn}`));
    expect((await sendMessage(booted, rootId, `message ${turn}`)).status).toBe(202);
    await (await conversationOf(booted, rootId)).waitForIdle(ctx);
  }
  return rootId;
}

async function listEntries(booted: SyncServer, threadId: string, query: Record<string, string>) {
  const search = new URLSearchParams(query).toString();
  return callApi(booted, "GET", `/threads/${threadId}/entries${search ? `?${search}` : ""}`);
}

async function page(booted: SyncServer, threadId: string, query: Record<string, string>) {
  const res = await listEntries(booted, threadId, query);
  expect(res.status).toBe(200);
  const body = ListEntriesResponseSchema.parse(res.json);
  return { ids: body.items.map((item) => EntryShape.parse(item).id), more: body.more };
}

describe("GET /threads/:id/entries", () => {
  it("pages back from the newest entry with maxEntryId, newest first", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted, 3);
    const ids = await allIds(booted, rootId);
    expect(ids.length).toBeGreaterThanOrEqual(6);
    const newestFirst = [...ids].reverse();

    const first = await page(booted, rootId, { limit: "2" });
    expect(first).toEqual({ ids: newestFirst.slice(0, 2), more: true });

    // The transcript's `loadEarlier()`: everything up to just below the oldest entry it holds.
    const oldestHeld = first.ids.at(-1);
    if (typeof oldestHeld !== "number") throw new Error("no entry");
    const second = await page(booted, rootId, { maxEntryId: String(oldestHeld - 1), limit: "2" });
    expect(second.ids).toEqual(newestFirst.slice(2, 4));

    // The last page reaches the start: no next page.
    const rest = await page(booted, rootId, { maxEntryId: String(oldestHeld - 1) });
    expect(rest).toEqual({ ids: newestFirst.slice(2), more: false });
  });

  it("treats minEntryId and maxEntryId as inclusive, in either order", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted, 2);
    const ids = await allIds(booted, rootId);
    const [min, max] = [ids[1], ids[3]];
    if (min === undefined || max === undefined) throw new Error("too few entries");
    const between = ids.filter((id) => id >= min && id <= max);

    const ascending = await page(booted, rootId, {
      minEntryId: String(min),
      maxEntryId: String(max),
      order: "ascending",
    });
    expect(ascending).toEqual({ ids: between, more: false });
    const descending = await page(booted, rootId, {
      minEntryId: String(min),
      maxEntryId: String(max),
    });
    expect(descending.ids).toEqual([...between].reverse());
    expect(
      (await page(booted, rootId, { minEntryId: String(max), maxEntryId: String(max) })).ids,
    ).toEqual([max]);
  });

  it("includes the parent's history in a fork's page", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted, 2);
    const parentIds = await allIds(booted, rootId);
    const forked = await callApi(booted, "POST", `/threads/${rootId}/fork`, {
      requestId: nextRequestId(),
      title: "Fork",
    });
    expect(forked.status).toBe(201);
    const forkId = CreatedThreadResponseSchema.parse(forked.json).threadId;
    provider.enqueue(answer("fork answer"));
    expect((await sendMessage(booted, forkId, "in the fork")).status).toBe(202);
    await (await conversationOf(booted, forkId)).waitForIdle(ctx);

    const forkPage = await page(booted, forkId, { order: "ascending", limit: "200" });
    expect(forkPage.more).toBe(false);
    expect(forkPage.ids.slice(0, parentIds.length)).toEqual(parentIds);
    expect(forkPage.ids.length).toBeGreaterThan(parentIds.length);
    // The fork's own entries are not in the parent's history.
    expect(await allIds(booted, rootId)).toEqual(parentIds);
  });

  it("answers 404 for a missing or deleted thread", async () => {
    const booted = await boot();
    const rootId = await answeredRoot(booted, 1);
    const missing = await listEntries(booted, "999999", {});
    expect(missing.status).toBe(404);
    expect(ApiErrorSchema.parse(missing.json).error.code).toBe("not_found");

    expect((await listEntries(booted, rootId, {})).status).toBe(200);
    // No HTTP delete exists yet; project removal tombstones a root the same way.
    await booted.server.harness.commit(async (tx) => {
      const seed = booted.threads.projection().thread(rootId)?.doc;
      if (seed === undefined) throw new Error("root not projected");
      const row = await tx.doc(ThreadDocs, rootId, seed);
      row.deletedAt = Date.now();
    }, ctx);
    await vi.waitFor(() =>
      expect(booted.threads.projection().thread(rootId)?.doc.deletedAt).toBeDefined(),
    );
    const gone = await listEntries(booted, rootId, {});
    expect(gone.status).toBe(404);
    expect(ApiErrorSchema.parse(gone.json).error.code).toBe("not_found");
  });

  it("answers not_found when Durable has no conversation for the thread", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted, "No conversation");
    const result = await readThreadEntries({
      projection: booted.threads.projection(),
      // The real projection's thread, with a Harness that no longer finds its conversation.
      harness: { conversation: () => Promise.resolve(undefined) },
      threadId: rootId,
      query: ListEntriesQuerySchema.parse({}),
      context: ctx,
    });
    expect(result).toEqual({ kind: "not_found", message: "The thread has no conversation" });
  });

  it("answers 400 bad_request for non-numeric or zero ids, a bad order and a limit over 200", async () => {
    const booted = await boot();
    const rootId = await createRoot(booted, "Bad queries");
    const queries: Record<string, string>[] = [
      { maxEntryId: "abc" },
      { minEntryId: "12x" },
      { minEntryId: "0" },
      { maxEntryId: "0" },
      { order: "newest" },
      { limit: "201" },
    ];
    for (const query of queries) {
      const res = await listEntries(booted, rootId, query);
      expect({ query, status: res.status }).toEqual({ query, status: 400 });
      expect(ApiErrorSchema.parse(res.json).error.code).toBe("bad_request");
    }
  });
});
