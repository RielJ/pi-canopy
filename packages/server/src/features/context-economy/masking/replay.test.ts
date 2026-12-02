import type { EntryId } from "@earendil-works/pi-durable";
import type { AssistantMessage, JsonObject, Message, ToolCall } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { DEFAULT_COMMAND_TOOLS } from "../command";
import { assistantMessage } from "../compaction/vcc-fixtures";
import { DEFAULT_MASK_POLICY, type MaskPolicy } from "./plan-mask";
import { activeRange } from "./active-range";
import { type MaskReplayEntry, imageTokens, replayMasking } from "./replay";

function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value > 0;
}

function entryId(value: number): EntryId {
  if (!isEntryId(value)) throw new RangeError(`not an entry id: ${value}`);
  return value;
}

/** measured Opus prices, dollars per token. */
const READ = 0.2e-6;
const WRITE = 5e-6;

type Usage = AssistantMessage["usage"];

/** A recorded call that read `read` cached tokens and wrote `write`. */
function usage(read: number, write: number): Usage {
  const cost = { input: 0, output: 0, cacheRead: read * READ, cacheWrite: write * WRITE };
  return {
    input: 0,
    output: 0,
    cacheRead: read,
    cacheWrite: write,
    totalTokens: read + write,
    cost: { ...cost, total: cost.cacheRead + cost.cacheWrite },
  };
}

class Thread {
  readonly entries: MaskReplayEntry[] = [];
  #id = 1;
  #calls = 0;
  time = 1_000;

  constructor(readonly conversationId = 1) {}

  add(kind: string, model: readonly Message[], extra: Partial<MaskReplayEntry> = {}): number {
    const id = this.#id++;
    this.entries.push({
      id: entryId(id),
      conversationId: this.conversationId,
      kind,
      model,
      ...extra,
    });
    return id;
  }

  /** One tool round whose call was billed `read`/`write`. */
  call(input: {
    readonly name: string;
    readonly args: JsonObject;
    readonly result: string;
    readonly read: number;
    readonly write: number;
  }): number {
    const call: ToolCall = {
      type: "toolCall",
      id: `call-${++this.#calls}`,
      name: input.name,
      arguments: input.args,
    };
    this.add("pi.assistant", [
      {
        ...assistantMessage({ calls: [call] }),
        usage: usage(input.read, input.write),
        timestamp: this.time++,
      },
    ]);
    return this.add("pi.tool-result", [
      {
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: input.result }],
        isError: false,
        timestamp: this.time++,
      },
    ]);
  }
}

const big = (tag: string) => `${tag}\n${"x".repeat(4_000)}`;
const POLICY: MaskPolicy = { ...DEFAULT_MASK_POLICY, keepRecentTokens: 1_500, keepRecentRounds: 2 };
const TTL = 300_000;

/** Five reads of a.ts (each newer one makes the older stale), then a 10-minute gap. */
function threadWithGap(): Thread {
  const t = new Thread();
  t.add("pi.user", [{ role: "user", content: "go", timestamp: t.time++ }]);
  t.call({ name: "read", args: { path: "a.ts" }, result: big("1"), read: 0, write: 20_000 });
  for (const n of ["2", "3", "4"])
    t.call({ name: "read", args: { path: "a.ts" }, result: big(n), read: 20_000, write: 2_000 });
  t.time += 2 * TTL;
  // The call after the gap re-writes the cache: the recorded break.
  t.call({ name: "read", args: { path: "b.ts" }, result: big("b"), read: 5_000, write: 30_000 });
  t.call({ name: "read", args: { path: "c.ts" }, result: big("c"), read: 35_000, write: 2_000 });
  return t;
}

describe("replayMasking", () => {
  it("steps on the first call and after a TTL gap, then prices the removed tokens", () => {
    const row = replayMasking({
      conversationId: 1,
      visible: threadWithGap().entries,
      policy: POLICY,
      commandTools: DEFAULT_COMMAND_TOOLS,
      ttlMs: TTL,
      charsPerToken: 4,
    });
    expect(row.calls).toBe(6);
    expect(row.steps.ttl).toBe(1);
    expect(row.misjudgedSteps).toBe(0);
    expect(row.warmStepCost).toBe(0);
    // Reads 1 and 2 of a.ts are stale and older than the kept window (read 3 is inside it): ~990
    // tokens each come out of the break's write, then out of the next call's read.
    const perCall = 2 * 990;
    expect(row.savedCost).toBeGreaterThan(perCall * (WRITE + READ) * 0.98);
    expect(row.savedCost).toBeLessThan(perCall * (WRITE + READ) * 1.02);
  });

  it("saves nothing without a cold request", () => {
    const t = threadWithGap();
    const row = replayMasking({
      conversationId: 1,
      visible: t.entries,
      policy: POLICY,
      commandTools: DEFAULT_COMMAND_TOOLS,
      ttlMs: 100 * TTL,
      charsPerToken: 4,
    });
    expect(row.steps.ttl).toBe(0);
    expect(row.savedCost).toBe(0);
  });

  it("counts a near-threshold step on a warm call and charges its rewrite", () => {
    const row = replayMasking({
      conversationId: 1,
      visible: threadWithGap().entries,
      policy: POLICY,
      commandTools: DEFAULT_COMMAND_TOOLS,
      ttlMs: 100 * TTL,
      charsPerToken: 4,
      nearThreshold: { threshold: 22_500, margin: 0.1 },
    });
    expect(row.nearThresholdSteps).toBeGreaterThan(0);
    expect(row.warmStepCost).toBeGreaterThan(0);
  });

  it("replays only the conversation's own calls", () => {
    const t = threadWithGap();
    const row = replayMasking({
      conversationId: 2,
      visible: t.entries,
      policy: POLICY,
      commandTools: DEFAULT_COMMAND_TOOLS,
      ttlMs: TTL,
    });
    expect(row.calls).toBe(0);
  });
});

describe("activeRange", () => {
  it("starts at the newest compaction's marker and its first kept entry", () => {
    const t = new Thread();
    const old = t.add("pi.user", [{ role: "user", content: "old", timestamp: 1 }]);
    const kept = t.add("pi.user", [{ role: "user", content: "kept", timestamp: 2 }]);
    const marker = t.add("pi.compaction", [{ role: "user", content: "summary", timestamp: 3 }], {
      head: entryId(kept),
    });
    const ids = activeRange(t.entries).map((entry) => entry.id);
    expect(ids).toEqual([marker, kept]);
    expect(ids).not.toContain(old);
  });
});

describe("imageTokens", () => {
  function png(width: number, height: number): string {
    const head = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
    head.writeUInt32BE(13, 8);
    head.write("IHDR", 12);
    head.writeUInt32BE(width, 16);
    head.writeUInt32BE(height, 20);
    return head.toString("base64");
  }

  it("bills a PNG at width·height/750", () => {
    expect(imageTokens({ type: "image", mimeType: "image/png", data: png(300, 250) })).toBe(100);
  });

  it("caps a large image at 1,600", () => {
    expect(imageTokens({ type: "image", mimeType: "image/png", data: png(4000, 3000) })).toBe(
      1_600,
    );
  });

  it("assumes the cap for other formats", () => {
    expect(imageTokens({ type: "image", mimeType: "image/jpeg", data: "/9j/" })).toBe(1_600);
  });
});
