import { describe, expect, it } from "vitest";
import {
  THREAD_STATUS_PRECEDENCE,
  ThreadStatusSchema,
  assertNever,
  formatThreadStatus,
  type ThreadStatus,
  type ThreadStatusKind,
} from "./index";

const samples = [
  { kind: "archived" },
  { kind: "dropped" },
  { kind: "done" },
  { kind: "completing" },
  { kind: "building" },
  { kind: "discussing" },
  { kind: "queued", position: 2 },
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
    case "building":
    case "discussing":
    case "queued":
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
    const kinds = samples.map((s) => s.kind);
    expect([...THREAD_STATUS_PRECEDENCE].sort()).toEqual([...kinds].sort());
  });
});

describe("formatThreadStatus", () => {
  it("formats counted statuses", () => {
    expect(formatThreadStatus({ kind: "queued", position: 3 })).toBe("Queued #3");
    expect(formatThreadStatus({ kind: "waiting", settled: 1, total: 2 })).toBe("Waiting 1/2");
    expect(formatThreadStatus({ kind: "needs_you", cause: "merge_conflict" })).toBe("Needs you");
  });

  it("throws from assertNever on an impossible value at runtime", () => {
    expect(() => assertNever(JSON.parse('"x"') as never)).toThrow("Unexpected value");
  });
});
