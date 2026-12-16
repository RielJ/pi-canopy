import { ServerMessageSchema } from "@pi-canopy/shared/contract/sync/sync";
import { THREAD_STATUS_PRECEDENCE } from "@pi-canopy/shared/contract/threads/thread-status";
import { describe, expect, it } from "vitest";
import { sampleData } from "../fixtures";
import { STATUS_ROOT_ID, STRESS_ROOT_ID, WORST_ROOT_ID, mockGraphPatch } from "../graph-mock";

describe("mockGraphPatch", () => {
  it("serves both small sample roots on the all-roots graph, valid per the wire schema", () => {
    const patch = mockGraphPatch(undefined, 0);
    expect(ServerMessageSchema.safeParse(patch).success).toBe(true);
    const inRoot = (rootId: string) => patch.upsertNodes.filter((n) => n.rootId === rootId);
    // The head plus five threads, the same threads the chat list shows.
    expect(inRoot("root-canopy").map((n) => n.id)).toEqual([
      "root-canopy",
      "t-router",
      "t-auth",
      "t-build-list",
      "t-theme",
      "t-msw",
    ]);
    expect(inRoot("root-docs").length).toBeGreaterThanOrEqual(3);
    expect(patch.upsertEdges.some((edge) => edge.kind === "dependency")).toBe(true);
    expect(patch.upsertNodes.some((node) => node.forkGroupId !== null)).toBe(true);
    // The fixtures' `dependsOn`: t-auth and t-build-list wait on t-router.
    expect(patch.upsertNodes.find((n) => n.id === "t-router")?.unblocks).toBe(2);
  });

  it("follows the threads it is given: their mode and their dependsOn edges", () => {
    const threads = sampleData(0).threads.map((t) =>
      t.id === "t-router" ? { ...t, mode: "build" as const, dependsOn: ["t-theme"] } : t,
    );
    const patch = mockGraphPatch("root-canopy", 0, threads);
    expect(patch.upsertNodes.find((n) => n.id === "t-router")?.mode).toBe("build");
    const into = (id: string) =>
      patch.upsertEdges
        .filter((e) => e.kind === "dependency" && e.target === id)
        .map((e) => e.source)
        .toSorted();
    expect(into("t-router")).toEqual(["t-theme"]);
    expect(into("t-build-list")).toEqual(["t-router", "t-theme"]);
  });

  it("shows every status kind on the status gallery root", () => {
    const kinds = new Set(mockGraphPatch(STATUS_ROOT_ID, 0).upsertNodes.map((n) => n.status.kind));
    expect([...kinds].toSorted()).toEqual([...THREAD_STATUS_PRECEDENCE].toSorted());
  });

  it("serves every fixture root on the all-roots graph, and nothing else", () => {
    const roots = new Set(mockGraphPatch(undefined, 0).upsertNodes.map((n) => n.rootId));
    const fixtureRoots = new Set(sampleData(0).threads.map((t) => t.rootId));
    expect([...roots].toSorted()).toEqual([...fixtureRoots].toSorted());
  });

  it("serves a worst case at the real limits, valid per the wire schema", () => {
    const patch = mockGraphPatch(WORST_ROOT_ID, 0);
    expect(ServerMessageSchema.safeParse(patch).success).toBe(true);
    const titles = patch.upsertNodes.map((node) => node.title.length);
    expect(Math.max(...titles)).toBe(200);
    expect(Math.min(...titles)).toBe(1);
    expect(Math.max(...patch.upsertNodes.map((node) => node.unblocks))).toBe(13);
  });

  it("addresses each patch to the topic that asked for it", () => {
    expect(mockGraphPatch(undefined, 0).rootId).toBeUndefined();
    expect(mockGraphPatch("root-docs", 0).rootId).toBe("root-docs");
  });

  it("serves 500 nodes for the stress root and nothing for an unknown root", () => {
    expect(mockGraphPatch(STRESS_ROOT_ID, 0).upsertNodes).toHaveLength(500);
    expect(mockGraphPatch("nope", 0).upsertNodes).toHaveLength(0);
  });
});
