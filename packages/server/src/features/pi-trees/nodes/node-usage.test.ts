import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sqliteUsageLedger, type UsageLedger } from "@/features/engine/usage/usage-ledger";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { piThreadStats } from "@/features/tree-metrics/pi-thread-stats";
import { TreeRows } from "../tree-rows";
import { backfillNodeUsage, nodeOwner } from "./node-usage";

const assistant = (input: number, tools: string[] = []) => ({
  role: "assistant",
  provider: "anthropic",
  model: "claude-opus-5-5",
  timestamp: 1_000 + input,
  content: tools.map((name) => ({ type: "toolCall", id: `c-${name}`, name, arguments: {} })),
  usage: {
    input,
    output: 10,
    cacheRead: 100,
    cacheWrite: 5,
    totalTokens: input + 115,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 },
  },
  stopReason: "stop",
});

const sessionFile = (messages: unknown[]) =>
  [
    { type: "session", version: 3, id: "s", timestamp: "t", cwd: "/w" },
    ...messages.map((message, i) => ({
      type: "message",
      id: `e${i}`,
      parentId: i === 0 ? null : `e${i - 1}`,
      timestamp: "t",
      message,
    })),
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n");

let store: Store;
let rows: TreeRows;
let ledger: UsageLedger;
let dir: string;

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  ledger = sqliteUsageLedger({ store, now: () => 5 });
  dir = await mkdtemp(join(tmpdir(), "node-usage-"));
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe("pi node usage", () => {
  it("reads back the turns of a node that was mid-run, and shows them as the node's stats", async () => {
    const { tree, root } = rows.createTree({
      projectId: "p1",
      engine: "pi",
      title: "Tree",
      root: { role: "feature_head", title: "Head", cwd: "/w" },
    });
    const [settled] = rows.addNodes(tree.id, [
      { parentId: root.id, role: "feature_build", title: "Done" },
    ]);
    if (settled === undefined) throw new Error("child not added");
    const running = join(dir, "running.jsonl");
    await writeFile(running, sessionFile([assistant(1_000, ["read", "edit"]), assistant(2_000)]));
    const idle = join(dir, "idle.jsonl");
    await writeFile(idle, sessionFile([assistant(500)]));
    rows.setSession(root.id, { sessionFile: running, hostId: "h" });
    rows.setStatus(root.id, "running");
    rows.setSession(settled.id, { sessionFile: idle, hostId: "h" });

    expect(await backfillNodeUsage({ rows, ledger })).toBe(2);
    // An idle node settled after its last turn_end, which the ledger recorded live.
    expect(ledger.summary(nodeOwner(settled.id)).requests).toBe(0);

    const stats = piThreadStats({
      summary: ledger.summary(nodeOwner(root.id)),
      limitsOf: () => ({ window: 200_000, compactAt: 150_000 }),
    });
    expect(stats).toMatchObject({
      context: { tokens: 2_115, model: "claude-opus-5-5", window: 200_000, compactAt: null },
      usage: { requests: 2, input: 3_000, cost: 1 },
      toolCalls: [
        { name: "edit", count: 1 },
        { name: "read", count: 1 },
      ],
      lastRunAt: 3_000,
    });
  });
});
