/**
 * `ToolRouter` over the real `tool_results` log and SQLite tree store: the replay rules of
 * option1-rewrite.md slice 23.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { docKind } from "@/features/engine/ports/tree-store";
import { memoryNodeEngine } from "@/features/engine/ports/testing/memory-ports";
import {
  type CanopyTool,
  type CanopyToolCall,
  defineCanopyTool,
  toolText,
} from "@/features/engine/tools/canopy-tool";
import {
  INTERRUPTED_TEXT,
  NO_APPROVALS_TEXT,
  ToolRouter,
} from "@/features/engine/tools/tool-router";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { sqliteToolCallLog } from "./tool-call-log";
import { sqliteTreeStore, type SqliteTreeStore } from "./tree-store-sqlite";
import { TreeRows } from "./tree-rows";

const Count = docKind("test.count", z.int());
const countKey = { scope: "s", key: "count" };

let store: Store;
let trees: SqliteTreeStore;
let nodeId: string;
let runs: number;
let outside: string[];

const bump = defineCanopyTool({
  name: "bump",
  label: "Bump",
  description: "Adds one to the counter.",
  args: z.object({ by: z.int().default(1) }),
  replay: "safe",
  execute: async ({ by }, call, { store: tree }) => {
    runs += 1;
    const next = await tree.transact(async (tx) => {
      const value = ((await tx.read(Count, countKey)) ?? 0) + by;
      await tx.put(Count, countKey, value);
      await tx.send({ nodeId: call.nodeId, requestId: `bump-${value}`, kind: "steer", text: "x" });
      return value;
    });
    return toolText(`now ${next}`, { next });
  },
});

const failing = defineCanopyTool({
  name: "failing",
  label: "Failing",
  description: "Writes, then throws.",
  args: z.object({}),
  replay: "unsafe",
  execute: async (_args, _call, { store: tree }) => {
    runs += 1;
    await tree.transact((tx) => tx.put(Count, countKey, 99));
    throw new Error("boom");
  },
});

const external = defineCanopyTool({
  name: "external",
  label: "External",
  description: "Has an effect outside the store.",
  args: z.object({}),
  replay: "unsafe",
  execute: async () => {
    runs += 1;
    outside.push("effect");
    return toolText("done");
  },
});

/** Asks for approval when `by` is over 5; records whether the run was approved. */
const guarded = defineCanopyTool({
  name: "guarded",
  label: "Guarded",
  description: "Needs approval for big steps.",
  args: z.object({ by: z.int() }),
  replay: "safe",
  approval: async ({ by }, call) =>
    by > 5
      ? { callId: call.toolCallId, tool: "guarded", reason: "big step", detail: `${by}` }
      : undefined,
  execute: async (_args, call) => {
    runs += 1;
    return toolText(call.approved === true ? "approved run" : "plain run");
  },
});

const ALL: readonly CanopyTool[] = [bump, failing, external, guarded];

function router(
  toolsFor: () => readonly CanopyTool[] = () => ALL,
  approve?: ConstructorParameters<typeof ToolRouter>[0]["approve"],
) {
  return new ToolRouter({
    store: trees,
    engine: memoryNodeEngine(),
    log: sqliteToolCallLog({ store, trees, now: () => 1 }),
    toolsFor,
    ...(approve === undefined ? {} : { approve }),
  });
}

const call = (toolCallId: string): CanopyToolCall => ({ nodeId, toolCallId, now: () => 1 });
const outboxCount = () =>
  z.object({ n: z.int() }).parse(store.db.prepare("SELECT count(*) AS n FROM outbox").get()).n;
const resultCount = () =>
  z.object({ n: z.int() }).parse(store.db.prepare("SELECT count(*) AS n FROM tool_results").get())
    .n;

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  nodeId = rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "Tree",
    root: { role: "feature_head", title: "Root" },
  }).root.id;
  trees = sqliteTreeStore({ store, rows, now: () => 1 });
  runs = 0;
  outside = [];
});

afterEach(() => store.close());

describe("ToolRouter", () => {
  it("answers a replayed toolCallId from the log without running the tool again", async () => {
    const first = await router().call({ name: "bump", rawArgs: { by: 2 }, call: call("c1") });
    // A fresh router stands in for a restarted server reading the same database.
    const again = await router().call({ name: "bump", rawArgs: { by: 2 }, call: call("c1") });
    expect(first).toEqual(toolText("now 2", { next: 2 }));
    expect(again).toEqual(first);
    expect(runs).toBe(1);
    expect(await trees.read(Count, countKey)).toBe(2);
    expect(outboxCount()).toBe(1);
  });

  it("runs a new toolCallId", async () => {
    await router().call({ name: "bump", rawArgs: {}, call: call("c1") });
    await router().call({ name: "bump", rawArgs: {}, call: call("c2") });
    expect(runs).toBe(2);
    expect(await trees.read(Count, countKey)).toBe(2);
  });

  it("refuses a tool the node's role does not have, and logs nothing", async () => {
    const result = await router(() => [bump]).call({
      name: "external",
      rawArgs: {},
      call: call("c1"),
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: "text", text: "Tool external is not available to a feature_head node." },
    ]);
    expect(runs).toBe(0);
    expect(resultCount()).toBe(0);
  });

  it("keeps nothing from a call that throws, and lets its replay run", async () => {
    await expect(router().call({ name: "failing", rawArgs: {}, call: call("c1") })).rejects.toThrow(
      "boom",
    );
    expect(await trees.read(Count, countKey)).toBeUndefined();
    expect(resultCount()).toBe(0);
    await expect(router().call({ name: "failing", rawArgs: {}, call: call("c1") })).rejects.toThrow(
      "boom",
    );
    expect(runs).toBe(2);
  });

  it("does not rerun an unsafe call that was interrupted mid-run", async () => {
    const log = sqliteToolCallLog({ store, trees, now: () => 1 });
    // The server died after marking the call started and before its commit.
    await log.start(call("c1"), "external");
    const result = await router().call({ name: "external", rawArgs: {}, call: call("c1") });
    expect(result).toEqual({ content: [{ type: "text", text: INTERRUPTED_TEXT }], isError: true });
    expect(outside).toEqual([]);
  });

  it("logs an unsafe call's result so its replay returns it", async () => {
    await router().call({ name: "external", rawArgs: {}, call: call("c1") });
    const again = await router().call({ name: "external", rawArgs: {}, call: call("c1") });
    expect(again).toEqual(toolText("done"));
    expect(outside).toEqual(["effect"]);
  });

  it("asks before a call that needs approval, and passes the approval to the run", async () => {
    const asked: string[] = [];
    const yes = async ({ request }: { request: { detail: string } }) => {
      asked.push(request.detail);
      return { approved: true as const };
    };
    const small = await router(undefined, yes).call({
      name: "guarded",
      rawArgs: { by: 1 },
      call: call("c1"),
    });
    const big = await router(undefined, yes).call({
      name: "guarded",
      rawArgs: { by: 9 },
      call: call("c2"),
    });
    expect([small, big]).toEqual([toolText("plain run"), toolText("approved run")]);
    expect(asked).toEqual(["9"]);
    // A replay answers from the log and does not ask again.
    await router(undefined, yes).call({ name: "guarded", rawArgs: { by: 9 }, call: call("c2") });
    expect(asked).toEqual(["9"]);
  });

  it("refuses a call the user did not approve, or that no one can approve, and logs nothing", async () => {
    const no = async () => ({ approved: false as const, blockReason: "parked on card #3" });
    const refused = await router(undefined, no).call({
      name: "guarded",
      rawArgs: { by: 9 },
      call: call("c1"),
    });
    const unasked = await router().call({ name: "guarded", rawArgs: { by: 9 }, call: call("c2") });
    expect(refused).toEqual({
      content: [{ type: "text", text: "parked on card #3" }],
      isError: true,
    });
    expect(unasked).toEqual({
      content: [{ type: "text", text: NO_APPROVALS_TEXT }],
      isError: true,
    });
    expect(runs).toBe(0);
    expect(resultCount()).toBe(0);
  });

  it("logs an invalid-arguments error like any result", async () => {
    const result = await router().call({ name: "bump", rawArgs: { by: "x" }, call: call("c1") });
    expect(result.isError).toBe(true);
    expect(resultCount()).toBe(1);
    expect(runs).toBe(0);
  });
});
