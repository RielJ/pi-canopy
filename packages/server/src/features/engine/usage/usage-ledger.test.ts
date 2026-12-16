import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { sqliteUsageLedger, type UsageLedger, usageTurnOf } from "./usage-ledger";

const NODE = { kind: "node", id: "pt_1" } as const;

const assistant = (
  input: number,
  { tools = [], cost = 0.01 }: { tools?: string[]; cost?: number } = {},
) => ({
  role: "assistant",
  provider: "anthropic",
  model: "claude-opus-5-5",
  timestamp: 1_000 + input,
  content: [
    { type: "text", text: "ok" },
    ...tools.map((name) => ({ type: "toolCall", id: `c-${name}`, name, arguments: {} })),
  ],
  usage: {
    input,
    output: 10,
    cacheRead: 100,
    cacheWrite: 5,
    totalTokens: input + 115,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
  },
  stopReason: "stop",
});

let store: Store;
let ledger: UsageLedger;
let dir: string;

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  ledger = sqliteUsageLedger({ store, now: () => 5 });
  dir = await mkdtemp(join(tmpdir(), "usage-ledger-"));
});

afterEach(async () => {
  store.close();
  await rm(dir, { recursive: true, force: true });
});

describe("usage ledger", () => {
  it("records one row per turn_end, once", () => {
    const event = {
      type: "turn_end",
      messageEntryId: "e1",
      message: assistant(20),
      toolResults: [],
    };
    ledger.recordEvent(NODE, event);
    ledger.recordEvent(NODE, event);
    ledger.recordEvent(NODE, { type: "turn_start" });
    ledger.recordEvent(NODE, { type: "turn_end", messageEntryId: "e0", message: { role: "user" } });

    expect(ledger.summary(NODE)).toMatchObject({
      requests: 1,
      input: 20,
      output: 10,
      cacheRead: 100,
      cacheWrite: 5,
      cost: 0.01,
      complete: true,
      last: { turnId: "e1", model: "claude-opus-5-5", at: 1_020 },
    });
    expect(ledger.summary({ kind: "node", id: "pt_2" })).toMatchObject({
      requests: 0,
      cost: 0,
      complete: true,
      last: undefined,
    });
  });

  it("marks spend incomplete when a request called a tool that runs its own models", () => {
    expect(
      usageTurnOf({ turnId: "e", message: assistant(1, { tools: ["read"] }), at: 0 })?.complete,
    ).toBe(true);
    const first = usageTurnOf({ turnId: "e1", message: assistant(1), at: 0 });
    if (first === undefined) throw new Error("no usage");
    ledger.record(NODE, first);
    ledger.recordEvent(NODE, {
      type: "turn_end",
      messageEntryId: "e2",
      message: assistant(2, { tools: ["read", "review_multi"] }),
    });
    expect(ledger.summary(NODE)).toMatchObject({
      requests: 2,
      complete: false,
      toolCalls: [
        { name: "read", count: 1 },
        { name: "review_multi", count: 1 },
      ],
    });
  });

  it("backfills the turns a crash missed from the session file, without counting one twice", async () => {
    const file = join(dir, "session.jsonl");
    const line = (id: string, message: unknown) =>
      JSON.stringify({
        type: "message",
        id,
        parentId: null,
        timestamp: "2026-12-15T10:00:00.000Z",
        message,
      });
    await writeFile(
      file,
      [
        JSON.stringify({ type: "session", id: "s", timestamp: "2026-12-15T10:00:00.000Z" }),
        line("u1", { role: "user", content: "hi", timestamp: 1 }),
        line("e1", assistant(20)),
        line("e2", assistant(30)),
        '{"type":"message","id":"e3","message":{"role":"assistant"', // torn last line
      ].join("\n"),
    );
    // e1 was recorded live before the crash.
    ledger.recordEvent(NODE, { type: "turn_end", messageEntryId: "e1", message: assistant(20) });

    expect(await ledger.backfill(NODE, file)).toBe(1);
    expect(await ledger.backfill(NODE, file)).toBe(0);
    expect(ledger.summary(NODE)).toMatchObject({ requests: 2, input: 50, cost: 0.02 });
    expect(await ledger.backfill(NODE, join(dir, "missing.jsonl"))).toBe(0);
  });
});
