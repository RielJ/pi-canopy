import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { isBlockingDependency } from "@/features/threads/lifecycle/derive-status";
import { fakeProjection, fakeThread } from "@/features/threads/views/testing";
import { chainHold, chainKeepsWorktree, chainLocation, chainMembers } from "./chain";

const BUILD = {
  worktree: "/data/worktrees/n1",
  branch: "pi-canopy/n1",
  startSha: "a".repeat(40),
} as const;

function node(id: string, index: number, overrides: Partial<ThreadDoc> = {}) {
  return fakeThread(id, {
    title: `Node ${id}`,
    mode: "build",
    lifecycle: "draft",
    chain: { firstId: "n1", index, length: 3 },
    ...overrides,
  });
}

/** A 3-node chain n1 → n2 → n3, and n4 outside it depending on n1. */
function tree(
  lifecycles: [ThreadDoc["lifecycle"], ThreadDoc["lifecycle"], ThreadDoc["lifecycle"]],
) {
  return fakeProjection([
    node("n1", 0, { lifecycle: lifecycles[0], build: BUILD }),
    node("n2", 1, { lifecycle: lifecycles[1], dependsOn: ["n1"] }),
    node("n3", 2, { lifecycle: lifecycles[2], dependsOn: ["n2"] }),
    fakeThread("n4", { mode: "build", lifecycle: "draft", dependsOn: ["n1"] }),
  ]);
}

const idle = () => false;

describe("chain agents (U6)", () => {
  it("lists the chain first node first and gives later nodes the first node's worktree", () => {
    const projection = tree(["completed", "active", "draft"]);
    const n3 = projection.thread("n3");
    if (n3 === undefined) throw new Error("no n3");
    expect(chainMembers(projection, n3).map((each) => each.id)).toEqual(["n1", "n2", "n3"]);
    const shared = { path: BUILD.worktree, branch: BUILD.branch };
    expect(chainLocation(projection, n3.doc)).toEqual(shared);
    expect(chainLocation(projection, projection.thread("n2")?.doc ?? n3.doc)).toEqual(shared);
    // The first node makes the worktree; a node outside the chain makes its own.
    expect(chainLocation(projection, projection.thread("n1")?.doc ?? n3.doc)).toBeUndefined();
    expect(chainLocation(projection, projection.thread("n4")?.doc ?? n3.doc)).toBeUndefined();
  });

  it("holds a node until the nodes before it are Done", () => {
    const early = tree(["active", "draft", "draft"]);
    expect(chainHold(early, "n2", idle)).toBe('"Node n1" comes first in the chain');
    expect(chainHold(early, "n3", idle)).toBe('"Node n1" comes first in the chain');
    expect(chainHold(early, "n1", idle)).toBeUndefined();

    const later = tree(["completed", "draft", "draft"]);
    expect(chainHold(later, "n2", idle)).toBeUndefined();
    expect(chainHold(later, "n3", idle)).toBe('"Node n2" comes first in the chain');
  });

  it("holds every node while another node of the chain has a run going", () => {
    const projection = tree(["completed", "draft", "draft"]);
    // n1's run is still finishing after its finish() set Done.
    const n1Running = (id: string) => id === "n1";
    expect(chainHold(projection, "n2", n1Running)).toBe(
      '"Node n1" is working in the chain\'s worktree',
    );
    // A reopened n1 waits while n2 builds.
    const reopened = tree(["active", "completed", "draft"]);
    expect(chainHold(reopened, "n1", (id) => id === "n2")).toBe(
      '"Node n2" is working in the chain\'s worktree',
    );
  });

  it("lets a dependent outside the chain start once node 1 is Done", () => {
    const projection = tree(["completed", "active", "draft"]);
    expect(isBlockingDependency(projection.thread("n1")?.doc)).toBe(false);
    expect(chainHold(projection, "n4", (id) => id === "n2")).toBeUndefined();
  });

  it("keeps the worktree until every node of the chain is Done", () => {
    const running = tree(["completed", "completed", "active"]);
    const n1 = running.thread("n1");
    const n3 = running.thread("n3");
    if (n1 === undefined || n3 === undefined) throw new Error("missing nodes");
    expect(chainKeepsWorktree(running, n1)).toBe(true);
    const done = tree(["completed", "completed", "completed"]);
    const last = done.thread("n3");
    if (last === undefined) throw new Error("no n3");
    expect(chainKeepsWorktree(done, last)).toBe(false);
  });
});
