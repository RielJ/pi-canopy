import type { GateRecord } from "@pi-canopy/shared/gate/gate";
import type { ForkGroup } from "@pi-canopy/shared/threads/fork-group";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { describe, expect, it } from "vitest";
import type { TurnStarter } from "../derive-status";
import { rollUpReady, type RollUpView } from "./server-roll-up";

function doc(overrides: Partial<ThreadDoc> = {}): ThreadDoc {
  return {
    kind: "fork",
    title: "Node",
    rootId: "1",
    parentId: "sub",
    forkGroupId: "g",
    anchorEntryId: null,
    brief: null,
    mode: "build",
    lifecycle: "completed",
    archived: false,
    dependsOn: [],
    summary: "done",
    dropReason: null,
    createdAt: 1,
    ...overrides,
  };
}

const PASS: GateRecord = {
  result: "pass",
  requestId: "launch-1",
  failures: 0,
  toParent: false,
  failed: [],
  filesOutsideOwns: [],
  manual: 0,
  at: 1,
};

const GROUP: ForkGroup = {
  id: "g",
  anchorEntryId: "e",
  branchIds: ["a", "b"],
  state: "settled",
  createdAt: 1,
};

/** HEAD "1" → sub-head "sub" (discuss) → two Done Build children; `sub` shows `status`. */
function view(status: ThreadStatus, turnStartedBy: TurnStarter | null): RollUpView {
  const rows: Record<string, ThreadDoc> = {
    "1": doc({
      kind: "head",
      parentId: null,
      forkGroupId: null,
      mode: "discuss",
      lifecycle: "active",
      featureOf: "driver",
      lead: "head",
    }),
    sub: doc({
      parentId: "1",
      mode: "discuss",
      planId: "plan-area",
      lifecycle: "active",
      summary: null,
    }),
    a: doc({ gate: PASS }),
    b: doc({ gate: PASS }),
  };
  return {
    thread: (id) => (rows[id] === undefined ? undefined : { doc: rows[id] }),
    forkGroups: (id) => (id === "sub" ? [GROUP] : []),
    status: (id) => (id === "sub" ? status : { kind: "done" }),
    runtime: () => ({ turnStartedBy }),
  };
}

describe("rollUpReady: a sub-head between turns", () => {
  it("rolls up an idle sub-head whose children are Done", () => {
    expect(rollUpReady(view({ kind: "idle" }, null), "sub")).toBe(true);
  });

  it("treats turn_finished from a turn no message of yours started as idle", () => {
    const finished: ThreadStatus = { kind: "needs_you", cause: "turn_finished" };
    expect(rollUpReady(view(finished, "node"), "sub")).toBe(true);
    // Unknown starter (say, a boot that found no request id): it asks you nothing either.
    expect(rollUpReady(view(finished, null), "sub")).toBe(true);
  });

  it("holds the roll-up while an answer to your own message is open", () => {
    const finished: ThreadStatus = { kind: "needs_you", cause: "turn_finished" };
    expect(rollUpReady(view(finished, "you"), "sub")).toBe(false);
  });

  it.each(["ask_user", "approval", "edit_blocked"] as const)(
    "holds the roll-up on Needs you (%s)",
    (cause) => {
      expect(rollUpReady(view({ kind: "needs_you", cause }, "node"), "sub")).toBe(false);
    },
  );
});
