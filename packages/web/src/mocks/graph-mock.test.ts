import { ServerMessageSchema, THREAD_STATUS_PRECEDENCE } from "@pi-canopy/shared";
import { describe, expect, it } from "vitest";
import { STRESS_ROOT_ID, mockGraphPatch } from "./graph-mock";

describe("mockGraphPatch", () => {
  it("serves both sample roots on the all-roots graph, valid per the wire schema", () => {
    const patch = mockGraphPatch(undefined, 0);
    expect(ServerMessageSchema.safeParse(patch).success).toBe(true);
    const inRoot = (rootId: string) => patch.upsertNodes.filter((n) => n.rootId === rootId);
    expect(inRoot("root-canopy")).toHaveLength(60);
    expect(inRoot("root-docs").length).toBeGreaterThan(3);
    expect(patch.upsertEdges.some((edge) => edge.kind === "dependency")).toBe(true);
    expect(patch.upsertNodes.some((node) => node.forkGroupId !== null)).toBe(true);
  });

  it("shows every status kind", () => {
    const kinds = new Set(mockGraphPatch(undefined, 0).upsertNodes.map((n) => n.status.kind));
    expect([...kinds].toSorted()).toEqual([...THREAD_STATUS_PRECEDENCE].toSorted());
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
