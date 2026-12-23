import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import { expect, it } from "vitest";
import type { TreeRecord } from "../../records/thread-records";
import { startedSessions } from "../started-sessions";

const tree = (closed: TreeRecord["closed"] = null): TreeRecord => ({
  id: "t",
  title: "Search",
  harness: "pi",
  projectId: null,
  repo: { path: "/r", baseBranch: "main", baseSha: "a" },
  driverId: "h",
  closed,
  buildChoice: null,
  splitsUnasked: false,
  system: null,
  createdAt: 1,
});
const IDLE: ThreadStatus = { kind: "idle" };
const BUILDING: ThreadStatus = { kind: "building" };
const status = (own: ThreadStatus, child: ThreadStatus, more = {}) =>
  startedSessions([
    {
      tree: tree(),
      nodes: [
        { id: "t", status: own },
        { id: "c", status: child },
      ],
      isMerged: false,
      ...more,
    },
  ])[0]?.status.kind;

it("shows what needs the user before what works", () => {
  expect(status(IDLE, BUILDING)).toBe("building");
  expect(status(BUILDING, { kind: "needs_you", cause: "turn_finished" })).toBe("needs_you");
  expect(status(IDLE, IDLE)).toBe("idle");
});

it("shows how it ended, and leaves out an abandoned one", () => {
  expect(status(IDLE, BUILDING, { isMerged: true })).toBe("merged");
  expect(status(IDLE, IDLE, { tree: tree({ outcome: "done", at: 1, reason: null }) })).toBe("done");
  expect(
    status(IDLE, IDLE, { tree: tree({ outcome: "abandoned", at: 1, reason: null }) }),
  ).toBeUndefined();
});
