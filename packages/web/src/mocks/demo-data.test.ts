import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { describe, expect, it } from "vitest";
import { DEMO_ROOT_ID, toDemoData } from "./demo-data";
import { sampleData } from "./fixtures";
import { POLYGLOT_ROOT_ID, polyglotRoot } from "./polyglot-mock";
import { STATUS_GALLERY_ROOT_ID } from "./status-gallery";

const NOW = 1_800_000_000_000;

function demo() {
  const data = sampleData(NOW);
  const polyglot = polyglotRoot(NOW);
  data.roots.push(polyglot.root);
  data.threads.push(...polyglot.threads);
  Object.assign(data.threadViews, polyglot.threadViews);
  return toDemoData(data, NOW);
}

function depth(threads: readonly ChatListItem[], id: string): number {
  const parent = threads.find((thread) => thread.id === id)?.parentId ?? null;
  return parent === null ? 0 : 1 + depth(threads, parent);
}

describe("toDemoData", () => {
  it("drops the dev-only roots and puts the demo tree first", () => {
    const data = demo();
    const rootIds = data.roots.map((root) => root.id);
    expect(rootIds[0]).toBe(DEMO_ROOT_ID);
    expect(rootIds).not.toContain(STATUS_GALLERY_ROOT_ID);
    expect(rootIds).not.toContain(POLYGLOT_ROOT_ID);
    expect(data.threads.some((thread) => !rootIds.includes(thread.rootId))).toBe(false);
  });

  it("builds a tree deeper than it is wide", () => {
    const tree = demo().threads.filter((thread) => thread.rootId === DEMO_ROOT_ID);
    const maxDepth = Math.max(...tree.map((thread) => depth(tree, thread.id)));
    const maxChildren = Math.max(
      ...tree.map((node) => tree.filter((thread) => thread.parentId === node.id).length),
    );
    expect(maxDepth).toBeGreaterThanOrEqual(4);
    expect(maxChildren).toBeLessThanOrEqual(3);
  });

  it("gives every thread a transcript", () => {
    const data = demo();
    const missing = data.threads.filter((thread) => data.threadViews[thread.id] === undefined);
    expect(missing.map((thread) => thread.id)).toEqual([]);
  });

  it("puts each waiter under the node it waits on", () => {
    const { threads } = demo();
    const byId = new Map(threads.map((thread) => [thread.id, thread]));
    const isAncestor = (ancestor: string, id: string): boolean => {
      const parent = byId.get(id)?.parentId ?? null;
      return parent !== null && (parent === ancestor || isAncestor(ancestor, parent));
    };
    // A dependency on a settled node (t-theme is Done) no longer blocks, so only open ones count.
    const open = threads.flatMap((thread) =>
      thread.dependsOn
        .filter((dep) => byId.get(dep)?.status.kind !== "done")
        .map((dep) => [dep, thread.id] as const),
    );
    expect(open.filter(([dep, id]) => !isAncestor(dep, id))).toEqual([]);
  });

  it("keeps fork groups in line with each thread's parent", () => {
    const { threads, forkGroups } = demo();
    for (const group of forkGroups) {
      for (const id of group.branchIds) {
        expect(threads.find((thread) => thread.id === id)?.parentId).toBe(group.parentId);
      }
    }
  });

  it("shows tree nodes as Build nodes", () => {
    const { threads } = demo();
    const parents = new Set(threads.map((thread) => thread.parentId));
    const discussInTree = threads.filter(
      (thread) => thread.mode === "discuss" && (thread.parentId !== null || parents.has(thread.id)),
    );
    expect(discussInTree.map((thread) => thread.id)).toEqual([]);
    expect(threads.some((thread) => thread.status.kind === "discussing")).toBe(false);
  });
});
