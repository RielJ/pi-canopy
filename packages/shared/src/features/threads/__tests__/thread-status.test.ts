import { describe, expect, it } from "vitest";
import {
  THREAD_STATUS_PRECEDENCE,
  ThreadStatusSchema,
  assertNever,
  formatThreadStatus,
  type ThreadStatus,
  type ThreadStatusKind,
} from "../thread-status";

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
  { kind: "waiting", settled: 1, total: 3 },
  { kind: "waiting_on_sibling" },
  { kind: "behind_dep" },
  { kind: "ready" },
  { kind: "needs_you", cause: "ask_user" },
  { kind: "idle" },
] satisfies ThreadStatus[];

/** Fails to compile if a variant is added without a case here. */
function kindOf(status: ThreadStatus): ThreadStatusKind {
  switch (status.kind) {
    case "archived":
    case "dropped":
    case "done":
    case "completing":
    case "checking":
    case "checks_queued":
    case "waiting_on_node":
    case "waiting_on_parent":
    case "building":
    case "discussing":
    case "splitting":
    case "queued":
    case "merged":
    case "failed":
    case "waiting":
    case "waiting_on_sibling":
    case "behind_dep":
    case "ready":
    case "needs_you":
    case "idle":
      return status.kind;
    default:
      return assertNever(status);
  }
}

describe("ThreadStatusSchema", () => {
  it.each(samples)("accepts $kind", (sample) => {
    expect(ThreadStatusSchema.parse(sample)).toEqual(sample);
    expect(kindOf(sample)).toBe(sample.kind);
  });

  it("rejects an unknown kind", () => {
    expect(ThreadStatusSchema.safeParse({ kind: "sleeping" }).success).toBe(false);
  });

  it("rejects a queue position of 0", () => {
    expect(ThreadStatusSchema.safeParse({ kind: "queued", position: 0 }).success).toBe(false);
  });

  it("rejects waiting with settled > total", () => {
    expect(ThreadStatusSchema.safeParse({ kind: "waiting", settled: 4, total: 3 }).success).toBe(
      false,
    );
  });

  it("rejects needs_you without a cause", () => {
    expect(ThreadStatusSchema.safeParse({ kind: "needs_you" }).success).toBe(false);
  });
});

describe("THREAD_STATUS_PRECEDENCE", () => {
  it("lists every kind exactly once", () => {
    const kinds = new Set(samples.map((s) => s.kind));
    expect([...THREAD_STATUS_PRECEDENCE].sort()).toEqual([...kinds].sort());
  });

  it("ranks splitting right after discussing, before queued (W10.4)", () => {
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
  it("formats counted statuses", () => {
    expect(formatThreadStatus({ kind: "queued", position: 3 })).toBe("Queued #3");
    expect(formatThreadStatus({ kind: "waiting", settled: 1, total: 2 })).toBe("Waiting 1/2");
    expect(formatThreadStatus({ kind: "needs_you", cause: "merge_conflict" })).toBe("Your turn");
    expect(formatThreadStatus({ kind: "needs_you", cause: "looping" })).toBe("Looping");
  });

  it("formats splitting", () => {
    expect(formatThreadStatus({ kind: "splitting" })).toBe("Splitting");
  });

  it("formats merged", () => {
    expect(formatThreadStatus({ kind: "merged" })).toBe("Merged");
  });

  it("throws from assertNever on an impossible value at runtime", () => {
    expect(() => assertNever(JSON.parse('"x"') as never)).toThrow("Unexpected value");
  });
});
