import { describe, expect, it } from "vitest";
import { ThreadStatusSchema, type ThreadStatus, type ThreadStatusKind } from "../thread-fields";
import { assertNever, formatThreadStatus, THREAD_STATUS_PRECEDENCE } from "../thread-status";

const samples = [
  { kind: "archived" },
  { kind: "dropped" },
  { kind: "done" },
  { kind: "completing" },
  { kind: "checking" },
  { kind: "checks_queued", since: 1_700_000_000_000 },
  { kind: "waiting_on_node", nodeId: "n2", title: "Auth API" },
  { kind: "waiting_on_parent" },
  { kind: "waiting_on_parent", handedOverFrom: "Auth API" },
  { kind: "building" },
  { kind: "discussing" },
  { kind: "splitting" },
  { kind: "queued", position: 2 },
  { kind: "merged" },
  { kind: "failed", reason: "rate limited" },
  { kind: "blocked" },
  { kind: "waiting", settled: 1, total: 3 },
  { kind: "waiting_on_command" },
  { kind: "waiting_on_sibling" },
  { kind: "behind_dep" },
  { kind: "ready" },
  { kind: "needs_you", cause: "ask_user" },
  { kind: "idle" },
] satisfies ThreadStatus[];

describe("THREAD_STATUS_PRECEDENCE", () => {
  it("lists every kind exactly once", () => {
    const kinds = new Set(samples.map((s) => s.kind));
    expect([...THREAD_STATUS_PRECEDENCE].sort()).toEqual([...kinds].sort());
    expect(new Set(THREAD_STATUS_PRECEDENCE).size).toBe(THREAD_STATUS_PRECEDENCE.length);
  });

  it("ranks splitting right after discussing, before queued", () => {
    const at = THREAD_STATUS_PRECEDENCE.indexOf("splitting");
    expect(THREAD_STATUS_PRECEDENCE[at - 1]).toBe("discussing");
    expect(THREAD_STATUS_PRECEDENCE[at + 1]).toBe("queued");
  });

  it("ranks merged after the running statuses and above needs_you", () => {
    const at = (kind: ThreadStatusKind) => THREAD_STATUS_PRECEDENCE.indexOf(kind);
    expect(at("merged")).toBeGreaterThan(at("discussing"));
    expect(at("merged")).toBeLessThan(at("failed"));
    expect(at("merged")).toBeLessThan(at("needs_you"));
  });
});

describe("formatThreadStatus", () => {
  it.each(samples)("gives $kind a label", (sample) => {
    expect(ThreadStatusSchema.parse(sample)).toEqual(sample);
    expect(formatThreadStatus(sample)).not.toBe("");
  });

  it("formats counted statuses", () => {
    expect(formatThreadStatus({ kind: "queued", position: 3 })).toBe("Queued #3");
    expect(formatThreadStatus({ kind: "waiting", settled: 1, total: 2 })).toBe("Waiting 1/2");
    expect(formatThreadStatus({ kind: "needs_you", cause: "merge_conflict" })).toBe("Your turn");
    expect(formatThreadStatus({ kind: "needs_you", cause: "looping" })).toBe("Looping");
  });

  it("formats splitting and merged", () => {
    expect(formatThreadStatus({ kind: "splitting" })).toBe("Splitting");
    expect(formatThreadStatus({ kind: "merged" })).toBe("Merged");
  });

  it("throws from assertNever on an impossible value at runtime", () => {
    expect(() => assertNever(JSON.parse('"x"') as never)).toThrow("Unexpected value");
  });
});
