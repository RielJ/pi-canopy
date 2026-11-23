import { THREAD_STATUS_PRECEDENCE } from "@pi-canopy/shared";
import { describe, expect, it } from "vitest";
import { sampleData } from "./fixtures";

describe("sampleData fork groups", () => {
  const data = sampleData(0);
  const byId = new Map(data.threads.map((thread) => [thread.id, thread]));

  it("has a group with one branch per status kind", () => {
    const gallery = data.forkGroups.find((group) => group.id === "g-docs");
    const kinds = gallery?.branchIds.map((id) => byId.get(id)?.status.kind);
    expect(kinds).toEqual([...THREAD_STATUS_PRECEDENCE]);
  });

  it("points every group at threads that exist under its parent", () => {
    for (const group of data.forkGroups) {
      expect(byId.has(group.parentId)).toBe(true);
      for (const id of group.branchIds) expect(byId.get(id)?.parentId).toBe(group.parentId);
    }
  });

  it("keeps each root's counts in step with its threads", () => {
    for (const root of data.roots) {
      const live = data.threads.filter((thread) => thread.rootId === root.id && !thread.archived);
      expect(root.threadCount).toBe(live.length);
    }
  });
});
