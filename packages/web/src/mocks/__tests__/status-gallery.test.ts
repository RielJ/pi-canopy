import { shortIds } from "@pi-canopy/shared/contract/threads/short-id";
import { THREAD_STATUS_PRECEDENCE } from "@pi-canopy/shared/contract/threads/thread-status";
import { describe, expect, it } from "vitest";
import { sampleData } from "../fixtures";
import { STATUS_GALLERY_ROOT_ID } from "../status-gallery";

describe("sampleData fork groups", () => {
  const data = sampleData(0);
  const byId = new Map(data.threads.map((thread) => [thread.id, thread]));

  it("has a group with one branch per status kind", () => {
    const gallery = data.forkGroups.find((group) => group.parentId === STATUS_GALLERY_ROOT_ID);
    const kinds = gallery?.branchIds.map((id) => byId.get(id)?.status.kind);
    expect(kinds).toEqual([...THREAD_STATUS_PRECEDENCE]);
  });

  it("puts the gallery on its own root, leaving each sample root small", () => {
    expect(STATUS_GALLERY_ROOT_ID).toBe("status-gallery");
    const root = data.roots.find((each) => each.id === STATUS_GALLERY_ROOT_ID);
    expect(root?.title).toBe("Every status");
    expect(byId.get(STATUS_GALLERY_ROOT_ID)).toMatchObject({ kind: "head", title: "Every status" });
    expect(data.threadViews[STATUS_GALLERY_ROOT_ID]).toBeDefined();
    const inRoot = (rootId: string) =>
      data.threads.filter((thread) => thread.rootId === rootId).map((thread) => thread.id);
    expect(inRoot("root-docs")).toEqual(["root-docs", "t-docs-build", "t-old"]);
    const samples = data.roots.filter((each) => each.id !== STATUS_GALLERY_ROOT_ID);
    for (const each of samples) expect(inRoot(each.id).length).toBeLessThanOrEqual(6);
  });

  it("gives gallery branches short ids of 4 to 6 characters, like real ones", () => {
    const short = shortIds(data.threads.map((thread) => thread.id));
    const branchIds =
      data.forkGroups.find((group) => group.parentId === STATUS_GALLERY_ROOT_ID)?.branchIds ?? [];
    expect(branchIds).toHaveLength(THREAD_STATUS_PRECEDENCE.length);
    for (const id of branchIds) {
      expect(short.get(id)?.length).toBeGreaterThanOrEqual(4);
      expect(short.get(id)?.length).toBeLessThanOrEqual(6);
    }
  });

  it("gives each chat a title no other chat has", () => {
    const titles = data.threads.map((thread) => thread.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("opens every gallery chat to a transcript", () => {
    for (const thread of data.threads) expect(data.threadViews[thread.id]).toBeDefined();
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
