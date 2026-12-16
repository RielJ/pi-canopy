import { describe, expect, it } from "vitest";
import { EngineStatusSchema, SetDenyListRequestSchema } from "../engine-status";

const status = {
  pi: { source: "installed", version: "1.10.0" },
  testedRange: ">=1.10.0 <1.11.0",
  cacheFix: "hook",
  hosts: [
    {
      hostId: "h1",
      class: "tree",
      pid: 4242,
      piVersion: "1.10.0",
      state: "running",
      sessions: 3,
      rssBytes: 180_000_000,
      startedAt: 1,
    },
  ],
  denyLists: {
    interactive: [{ extension: "idle", reason: "SIGTERMs the whole host", origin: "default" }],
    tree: [
      { extension: "idle", reason: "SIGTERMs the whole host", origin: "default" },
      { extension: "pi-lens", reason: "answers from another session's cwd", origin: "user" },
    ],
  },
  defaultDenyLists: {
    interactive: [],
    tree: [{ extension: "idle", reason: "SIGTERMs the whole host", origin: "default" }],
  },
};

describe("EngineStatusSchema", () => {
  it("accepts an installed release with hosts and deny-lists", () => {
    expect(EngineStatusSchema.parse(status)).toEqual(status);
  });

  it("needs a reason when the bundled SDK is in use", () => {
    const bundled = { ...status, pi: { source: "bundled", version: "1.10.0", note: "" } };
    expect(EngineStatusSchema.safeParse(bundled).success).toBe(false);
    const withReason = { ...bundled, pi: { ...bundled.pi, reason: "untested" } };
    expect(EngineStatusSchema.safeParse(withReason).success).toBe(true);
  });
});

describe("SetDenyListRequestSchema", () => {
  const entry = { extension: "peers", reason: "evicts the other session", origin: "user" };

  it("accepts a list for one host class", () => {
    const request = { requestId: "r1", hostClass: "tree", entries: [entry] };
    expect(SetDenyListRequestSchema.safeParse(request).success).toBe(true);
  });

  it("refuses a duplicate extension, an empty reason or an unknown class", () => {
    const base = { requestId: "r1", hostClass: "tree" };
    const bad = [
      { ...base, entries: [entry, { ...entry, reason: "again" }] },
      { ...base, entries: [{ ...entry, reason: "  " }] },
      { ...base, hostClass: "batch", entries: [] },
    ];
    for (const request of bad) {
      expect(SetDenyListRequestSchema.safeParse(request).success).toBe(false);
    }
  });
});
