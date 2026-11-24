/**
 * `GET /next` and the `next.rows` push on the graph topic (W11.2), on the acceptance server (the
 * same feature list as `main.ts`) with a scripted model.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextResponseSchema } from "@pi-canopy/shared/api/endpoints";
import type { NextRow } from "@pi-canopy/shared/api/views";
import { PlanSchema } from "@pi-canopy/shared/threads/plan";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AcceptanceServer,
  api,
  bootAcceptanceServer,
  connectWs,
  createRepo,
  createRoot,
  type Frame,
  pairOverHttp,
  type SyncClient,
} from "@/app/acceptance/acceptance-server";
import {
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";

let dir: string;
let provider: ScriptedProvider;
const servers: AcceptanceServer[] = [];
const clients: SyncClient[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-next-"));
  provider = createScriptedProvider();
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const booted of servers.splice(0)) await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

type Setup = { booted: AcceptanceServer; cookie: string; rootId: string };

/** A root whose first turn asks the user a question, so it is Needs you. */
async function setup(): Promise<Setup> {
  const booted = await bootAcceptanceServer({ dir, provider: provider.provider });
  servers.push(booted);
  const cookie = await pairOverHttp(booted);
  provider.enqueue(callTools(toolCall("ask_user", { question: "Postgres or SQLite?\nWhy" })));
  const rootId = await createRoot({
    booted,
    cookie,
    repoPath: await createRepo(join(dir, "repo")),
    message: "start",
  });
  return { booted, cookie, rootId };
}

async function getNext(setup: Setup, query = ""): Promise<{ status: number; rows: NextRow[] }> {
  const res = await api(setup.booted, setup.cookie, "GET", `/next${query}`);
  if (res.status !== 200) return { status: res.status, rows: [] };
  return { status: res.status, rows: NextResponseSchema.parse(res.json).rows };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function graphClient(setup: Setup, rootId?: string): Promise<SyncClient> {
  const upgrade = await connectWs({
    port: setup.booted.port,
    origin: setup.booted.origin,
    cookie: setup.cookie,
  });
  if (upgrade.kind !== "open") throw new Error(`upgrade refused: ${upgrade.status}`);
  clients.push(upgrade.client);
  upgrade.client.send({
    type: "subscribe",
    subscription: { topic: "graph", ...(rootId === undefined ? {} : { rootId }) },
  });
  return upgrade.client;
}

function isNextRows(frame: Frame): boolean {
  return frame.message.type === "next.rows";
}

function rowsOf(frame: Frame): NextRow[] {
  if (frame.message.type !== "next.rows") throw new Error(`not next.rows: ${frame.raw}`);
  return frame.message.rows;
}

function pendingPlan(threadId: string, id: string) {
  const branch = { title: "Branch", brief: "Do it", mode: "discuss", dependsOn: [], tags: [] };
  return PlanSchema.parse({
    id,
    threadId,
    toolCallId: `call-${id}`,
    taskId: `task-${id}`,
    branches: [
      { ...branch, key: "b1" },
      { ...branch, key: "b2" },
    ],
    createdAt: 1,
    updatedAt: 1,
    state: "pending",
  });
}

describe("GET /next (W11.2)", () => {
  it("lists a Needs-you root with its ask_user question, filtered by root", async () => {
    const s = await setup();
    const { status, rows } = await until(
      () => getNext(s),
      (value) => value.rows.length > 0,
    );
    expect(status).toBe(200);
    expect(rows).toEqual([
      expect.objectContaining({
        group: "needs-you",
        threadId: s.rootId,
        rootId: s.rootId,
        meta: "Postgres or SQLite?",
      }),
    ]);
    expect((await getNext(s, `?rootId=${s.rootId}`)).rows).toHaveLength(1);
    expect((await getNext(s, "?rootId=nope")).rows).toEqual([]);
    expect((await getNext(s, "?rootId=")).status).toBe(400);
  });
});

describe("next.rows on the graph topic (W11.2)", () => {
  it("follows the reset graph.patch, then pushes changed rows once", async () => {
    const s = await setup();
    await until(
      () => getNext(s),
      (value) => value.rows.length > 0,
    );
    const ws = await graphClient(s, s.rootId);
    const first = await ws.waitFor(isNextRows);
    const types = ws.frames.map((frame) => frame.message.type);
    expect(types.slice(0, 2)).toEqual(["graph.patch", "next.rows"]);
    expect(first.message).toMatchObject({ type: "next.rows", rootId: s.rootId });
    expect(rowsOf(first).map((row) => row.group)).toEqual(["needs-you"]);

    // A pending plan adds a row.
    const plans = s.booted.threads.plans();
    const plan = await plans.create(pendingPlan(s.rootId, "plan-1"));
    const start = ws.frames.length;
    const second = await ws.waitFor(isNextRows, { start });
    expect(rowsOf(second).map((row) => row.group)).toEqual(["needs-you", "plan"]);

    // Writing the same plan again changes nothing: no push.
    await plans.put(plan);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ws.frames.filter(isNextRows)).toHaveLength(2);
  });

  it("scopes rows to the subscription's root and omits rootId for every root", async () => {
    const s = await setup();
    await until(
      () => getNext(s),
      (value) => value.rows.length > 0,
    );
    const all = await graphClient(s);
    const other = await graphClient(s, "no-such-root");
    const allRows = await all.waitFor(isNextRows);
    expect(allRows.message).not.toHaveProperty("rootId");
    expect(rowsOf(allRows)).toHaveLength(1);
    expect(rowsOf(await other.waitFor(isNextRows))).toEqual([]);
  });
});
