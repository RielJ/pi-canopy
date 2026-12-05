import type { ContextEdit, EntryId } from "@earendil-works/pi-durable";
import type { JsonObject, Message, ToolCall } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { DEFAULT_COMMAND_TOOLS } from "../command";
import { assistantMessage } from "../compaction/vcc-fixtures";
import { activeRange } from "./active-range";
import { toolResultText } from "../vendor/condensed-milk/recall";
import { isPlaceholder } from "./mask-message";
import {
  DEFAULT_MASK_POLICY,
  type MaskEntry,
  type MaskPolicy,
  coldReason,
  planMask,
  warmMaskPlan,
} from "./plan-mask";

/** Durable assigns entry ids as positive integers; the brand only marks where they came from. */
function isEntryId(value: number): value is EntryId {
  return Number.isSafeInteger(value) && value > 0;
}

function entryId(value: number): EntryId {
  if (!isEntryId(value)) throw new RangeError(`not an entry id: ${value}`);
  return value;
}

/** Entries with increasing ids and timestamps, one message each. */
class Thread {
  readonly entries: MaskEntry[] = [];
  #id = 1;
  #time = 1_000;
  #calls = 0;

  add(kind: string, model: readonly Message[], extra: Partial<MaskEntry> = {}): number {
    const id = this.#id++;
    this.entries.push({ id: entryId(id), kind, model, ...extra });
    return id;
  }

  user(text: string): number {
    return this.add("pi.user", [{ role: "user", content: text, timestamp: this.#time++ }]);
  }

  /** One tool round; returns the result entry's id. */
  call(input: {
    readonly name: string;
    readonly args: JsonObject;
    readonly result: string;
    readonly isError?: boolean;
  }): number {
    const call: ToolCall = {
      type: "toolCall",
      id: `call-${++this.#calls}`,
      name: input.name,
      arguments: input.args,
    };
    this.add("pi.assistant", [{ ...assistantMessage({ calls: [call] }), timestamp: this.#time++ }]);
    return this.add("pi.tool-result", [
      {
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: input.result }],
        isError: input.isError ?? false,
        timestamp: this.#time++,
      },
    ]);
  }

  answer(text: string): number {
    return this.add("pi.assistant", [{ ...assistantMessage({ text }), timestamp: this.#time++ }]);
  }

  /** Writes a plan's edits the way the extension does: on a new bookkeeping entry. */
  apply(edits: readonly ContextEdit[]): void {
    this.add("canopy.mask", [], { edits });
  }
}

const big = (tag: string) => `${tag}\n${"x".repeat(4_000)}`;

/** Keeps the newest 2 rounds and about 1.5k tokens. */
const POLICY: MaskPolicy = {
  ...DEFAULT_MASK_POLICY,
  keepRecentTokens: 1_500,
  keepRecentRounds: 2,
};

function plan(thread: Thread, policy = POLICY) {
  return planMask({ entries: thread.entries, policy, commandTools: DEFAULT_COMMAND_TOOLS });
}

function targets(thread: Thread): number[] {
  return (plan(thread)?.edits ?? []).map((edit) => edit.target);
}

describe("planMask", () => {
  it("returns undefined while everything fits in the recent window", () => {
    const t = new Thread();
    t.user("go");
    t.call({ name: "read", args: { path: "a.ts" }, result: big("a") });
    expect(plan(t)).toBeUndefined();
  });

  it("masks old results and keeps the newest rounds verbatim", () => {
    const t = new Thread();
    t.user("go");
    const a = t.call({ name: "read", args: { path: "a.ts" }, result: big("a") });
    const b = t.call({ name: "read", args: { path: "b.ts" }, result: big("b") });
    t.call({ name: "read", args: { path: "a.ts" }, result: big("a2") });
    t.call({ name: "read", args: { path: "c.ts" }, result: big("c") });
    t.call({ name: "read", args: { path: "d.ts" }, result: big("d") });
    // a.ts was read again later, so the first read is stale; b.ts is the newest read of b.ts.
    expect(targets(t)).toEqual([a]);
    expect(targets(t)).not.toContain(b);
  });

  it("masks every older result once the newer reads of the same label exist", () => {
    const t = new Thread();
    t.user("go");
    const first = t.call({ name: "run", args: { argv: ["pnpm", "test"] }, result: big("1") });
    const second = t.call({ name: "run", args: { argv: ["pnpm", "test"] }, result: big("2") });
    t.call({ name: "run", args: { argv: ["pnpm", "test"] }, result: big("3") });
    t.call({ name: "read", args: { path: "x.ts" }, result: big("x") });
    t.call({ name: "read", args: { path: "y.ts" }, result: big("y") });
    expect(targets(t)).toEqual([first, second]);
  });

  it("keeps the newest error, small results and results of tools it does not mask", () => {
    const t = new Thread();
    t.user("go");
    const failed = t.call({
      name: "run",
      args: { argv: ["tsc"] },
      result: big("e"),
      isError: true,
    });
    t.call({ name: "run", args: { argv: ["tsc"] }, result: big("ok") });
    t.call({ name: "read", args: { path: "small.ts" }, result: "short" });
    // Stale (a newer call with the same label follows), but tree_recall is not a masked tool.
    t.call({ name: "tree_recall", args: { query: "plan" }, result: big("tree") });
    t.call({ name: "tree_recall", args: { query: "plan" }, result: big("tree2") });
    t.call({ name: "read", args: { path: "small.ts" }, result: "short again" });
    t.call({ name: "read", args: { path: "x.ts" }, result: big("x") });
    t.call({ name: "read", args: { path: "y.ts" }, result: big("y") });
    expect(targets(t)).toEqual([]);
    expect(failed).toBeGreaterThan(0);
  });

  it("masks long write arguments of old calls", () => {
    const t = new Thread();
    t.user("go");
    t.call({ name: "write", args: { path: "w.ts", content: "line\n".repeat(400) }, result: "ok" });
    t.call({ name: "read", args: { path: "x.ts" }, result: big("x") });
    t.call({ name: "read", args: { path: "y.ts" }, result: big("y") });
    const result = plan(t);
    expect(result?.args).toBe(1);
    const message =
      result?.edits[0]?.action === "replace" ? result.edits[0].messages[0] : undefined;
    const block = message?.role === "assistant" ? message.content[0] : undefined;
    expect(block?.type === "toolCall" ? block.arguments["path"] : undefined).toBe("w.ts");
  });

  it("writes placeholders, and finds nothing new right after its own edits are applied", () => {
    const t = new Thread();
    t.user("go");
    for (const path of ["a", "b", "a", "b", "c", "d"])
      t.call({ name: "read", args: { path }, result: big(path) });
    const first = plan(t);
    expect(first?.results).toBe(2);
    for (const edit of first?.edits ?? []) {
      const message = edit.action === "replace" ? edit.messages[0] : undefined;
      expect(message?.role === "toolResult" && isPlaceholder(toolResultText(message))).toBe(true);
    }
    t.apply(first?.edits ?? []);
    expect(plan(t)).toBeUndefined();
  });

  it("is deterministic", () => {
    const build = () => {
      const t = new Thread();
      t.user("go");
      for (const path of ["a", "a", "b", "c"])
        t.call({ name: "read", args: { path }, result: big(path) });
      return plan(t);
    };
    expect(build()).toEqual(build());
  });

  it("estimates the saved tokens at chars/4", () => {
    const t = new Thread();
    t.user("go");
    for (const path of ["a", "a", "b", "c"])
      t.call({ name: "read", args: { path }, result: big(path) });
    const result = plan(t);
    expect(result?.savedTokens).toBeGreaterThan(900);
    expect(result?.savedTokens).toBeLessThan(1_100);
  });
});

describe("large results (NC3)", () => {
  const huge = (tag: string) => `${tag}\n${"x".repeat(10_000)}`;

  function largePlan(thread: Thread) {
    return planMask({
      entries: thread.entries,
      policy: POLICY,
      commandTools: DEFAULT_COMMAND_TOOLS,
      largeResultChars: 8_000,
    });
  }

  it("masks an old large result even when it is the newest of its label, but never the newest error", () => {
    const t = new Thread();
    t.user("go");
    const unique = t.call({ name: "read", args: { path: "a.ts" }, result: huge("a") });
    t.call({ name: "read", args: { path: "b.ts" }, result: big("b") });
    t.call({ name: "run", args: { argv: ["tsc"] }, result: huge("e"), isError: true });
    t.call({ name: "read", args: { path: "c.ts" }, result: big("c") });
    t.call({ name: "read", args: { path: "d.ts" }, result: big("d") });
    // b.ts is old but under the large size and the newest of its label; the error is the newest.
    expect(largePlan(t)?.edits.map((edit) => edit.target)).toEqual([unique]);
    expect(targets(t)).toEqual([]);
  });

  it("a warm pass needs the gain, cuts at the oldest large result and batches everything after it", () => {
    const t = new Thread();
    t.user("go");
    const staleSmall = t.call({ name: "read", args: { path: "s.ts" }, result: big("s1") });
    t.call({ name: "read", args: { path: "s.ts" }, result: big("s2") });
    const large = t.call({ name: "read", args: { path: "a.ts" }, result: huge("a") });
    const staleAfter = t.call({ name: "read", args: { path: "b.ts" }, result: big("b1") });
    t.call({ name: "read", args: { path: "b.ts" }, result: big("b2") });
    t.call({ name: "read", args: { path: "c.ts" }, result: big("c") });
    t.call({ name: "read", args: { path: "d.ts" }, result: big("d") });
    const full = largePlan(t);
    if (full === undefined) throw new Error("no plan");
    expect(full.edits.map((edit) => edit.target)).toEqual([staleSmall, large, staleAfter]);

    const warm = { minResultChars: 8_000, minGainChars: 9_000 };
    const pass = warmMaskPlan({ plan: full, entries: t.entries, warm });
    // The stale read before the cut waits for a cold request; the one after it rides along free.
    expect(pass?.edits.map((edit) => edit.target)).toEqual([large, staleAfter]);
    expect(pass?.results).toBe(2);
    expect(
      warmMaskPlan({ plan: full, entries: t.entries, warm: { ...warm, minGainChars: 20_000 } }),
    ).toBeUndefined();

    // Once the pass is written, the same large result never counts toward the next pass.
    t.apply(pass?.edits ?? []);
    const next = largePlan(t);
    expect(
      next === undefined ? undefined : warmMaskPlan({ plan: next, entries: t.entries, warm }),
    ).toBeUndefined();
  });
});

describe("coldReason", () => {
  const ttlMs = 300_000;

  it("is first before any answer", () => {
    const t = new Thread();
    t.user("go");
    expect(coldReason({ entries: t.entries, now: 2_000, ttlMs })).toBe("first");
  });

  it("is undefined while the newest answer is within the cache lifetime", () => {
    const t = new Thread();
    t.user("go");
    t.answer("done");
    t.user("next");
    expect(coldReason({ entries: t.entries, now: 10_000, ttlMs })).toBeUndefined();
  });

  it("is ttl after one cache lifetime", () => {
    const t = new Thread();
    t.user("go");
    t.answer("done");
    expect(coldReason({ entries: t.entries, now: 1_001 + ttlMs + 1, ttlMs })).toBe("ttl");
  });

  it("is tools after a system patch that removes a tool", () => {
    const t = new Thread();
    t.user("go");
    t.answer("done");
    t.add("pi.system", [
      { role: "system", content: "", toolsRemoved: [{ name: "ffgrep" }], timestamp: 3_000 },
    ]);
    expect(coldReason({ entries: t.entries, now: 3_001, ttlMs })).toBe("tools");
  });

  it("is undefined after a patch that only changes sections: the cache survives it", () => {
    const t = new Thread();
    t.user("go");
    t.answer("done");
    t.add("pi.system", [
      { role: "system", content: "", sections: { canopy_context: "<ctx/>" }, timestamp: 3_000 },
    ]);
    expect(coldReason({ entries: t.entries, now: 3_001, ttlMs })).toBeUndefined();
  });

  it("is compaction after a compaction", () => {
    const t = new Thread();
    t.user("go");
    t.answer("done");
    t.add("pi.compaction", [{ role: "user", content: "summary", timestamp: 3_000 }], {
      head: entryId(4),
    });
    expect(coldReason({ entries: t.entries, now: 3_001, ttlMs })).toBe("compaction");
  });

  it("is compaction in Durable's range order, where the marker comes first", () => {
    const t = new Thread();
    t.user("go");
    t.answer("old work");
    const kept = t.user("next");
    t.answer("kept answer");
    const marker = t.add(
      "pi.compaction",
      [{ role: "user", content: "summary", timestamp: 3_000 }],
      {
        head: entryId(kept),
      },
    );
    const range = activeRange(t.entries);
    expect(range.map((entry) => entry.id)).toEqual([marker, kept, kept + 1]);
    expect(coldReason({ entries: range, now: 3_001, ttlMs })).toBe("compaction");
  });
});
