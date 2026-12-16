import { describe, expect, it } from "vitest";
import { ARCHIVED_REASON, CAPABILITIES, TreeHarnessSchema, type Capabilities } from "../harness";

function caps(on: boolean): Capabilities {
  const entries = CAPABILITIES.map((c) => [
    c,
    on ? { on: true } : { on: false, reason: ARCHIVED_REASON },
  ]);
  return Object.fromEntries(entries) as Capabilities;
}

describe("TreeHarnessSchema", () => {
  it("accepts a live pi tree", () => {
    const parsed = TreeHarnessSchema.safeParse({
      harness: "pi",
      archived: false,
      capabilities: caps(true),
    });
    expect(parsed.success).toBe(true);
  });

  it("accepts an archived tree with no harness", () => {
    const archived = TreeHarnessSchema.parse({ archived: true });
    expect(archived).toEqual({ archived: true });
  });

  it("rejects a live tree without a harness or capabilities", () => {
    expect(TreeHarnessSchema.safeParse({ archived: false }).success).toBe(false);
    expect(TreeHarnessSchema.safeParse({ archived: false, harness: "pi" }).success).toBe(false);
  });

  it("rejects the retired durable harness", () => {
    const live = TreeHarnessSchema.safeParse({
      harness: "durable",
      archived: false,
      capabilities: caps(true),
    });
    expect(live.success).toBe(false);
  });

  it("rejects an off capability without a reason", () => {
    const bad = { ...caps(true), fork: { on: false } };
    const parsed = TreeHarnessSchema.safeParse({
      harness: "pi",
      archived: false,
      capabilities: bad,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects a capability list that misses a flag", () => {
    const { fork: _fork, ...rest } = caps(true);
    const parsed = TreeHarnessSchema.safeParse({
      harness: "pi",
      archived: false,
      capabilities: rest,
    });
    expect(parsed.success).toBe(false);
  });
});
