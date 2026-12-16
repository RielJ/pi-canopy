import { describe, expect, it } from "vitest";
import { RootSummarySchema } from "@pi-canopy/shared/api/views";
import { IN_MEMORY, openStore } from "@/features/store/open-store";
import type { StoredEntry } from "@/features/engine/ports/tree-store";
import type { PiChild } from "../children/children";
import type { PiFeature } from "../graft/pi-graft";
import { TreeRows } from "../tree-rows";
import type { PiNodeGit } from "../worktrees/node-git";
import { buildPiGraph } from "./pi-projection";
import { piRootSummaries } from "./pi-roots";

async function twoTrees() {
  const store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 5 });
  const feature = rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "Faster search",
    root: { role: "feature_head", title: "Faster search", cwd: "/repo" },
  });
  const [index, cache, stale] = rows.addNodes(feature.tree.id, [
    { parentId: feature.root.id, role: "feature_build", title: "Index", cwd: "/repo" },
    { parentId: feature.root.id, role: "feature_build", title: "Cache", cwd: "/repo" },
    { parentId: feature.root.id, role: "feature_build", title: "Stale", cwd: "/repo" },
  ]);
  if (index === undefined || cache === undefined || stale === undefined) {
    throw new Error("nodes not added");
  }
  const plain = rows.createTree({
    projectId: "p2",
    engine: "pi",
    title: "Chat",
    root: { role: "plain_root", title: "Chat", cwd: "/elsewhere" },
  });
  return { store, rows, feature, plain, index, cache, stale };
}

function child(key: string, state: PiChild["state"], order: number): StoredEntry<PiChild> {
  return {
    key,
    value: { parentId: "p", title: key, brief: "b", dependsOn: [], state, order },
  };
}

describe("piRootSummaries", () => {
  it("lists a feature tree with its branch, base, merge state and progress, and a plain tree without", async () => {
    const { rows, feature, plain, index, cache, stale } = await twoTrees();
    const graph = buildPiGraph(rows, {
      children: (rootId) =>
        rootId === feature.root.id
          ? [
              child(index.id, "done", 1),
              child(cache.id, "started", 2),
              child(stale.id, "dropped", 3),
            ]
          : [],
      cards: {
        needsYou: (id) => (id === cache.id ? "ask_user" : undefined),
        pendingApprovals: () => [],
      },
    });
    const git: PiNodeGit = {
      repoPath: "/repo",
      branch: "canopy/feat-faster-search",
      mergeInto: "main",
      baseSha: "4f2a9c1d00",
    };
    const merged: PiFeature = { mergeState: "merged", cleanup: "offered" };

    const roots = piRootSummaries(rows, graph, {
      git: (rootId) => (rootId === feature.root.id ? git : undefined),
      feature: (rootId) => (rootId === feature.root.id ? merged : undefined),
    });

    expect(roots.map((root) => RootSummarySchema.parse(root))).toHaveLength(2);
    expect(roots.find((root) => root.id === feature.root.id)).toEqual({
      id: feature.root.id,
      title: "Faster search",
      repo: { path: "/repo", baseBranch: "main", baseSha: "4f2a9c1d00" },
      baseShortSha: "4f2a9c1",
      createdAt: 5,
      lastActivityAt: 5,
      threadCount: 4,
      statusCounts: { idle: 1, done: 1, needs_you: 1, dropped: 1 },
      projectId: "p1",
      feature: {
        branch: "canopy/feat-faster-search",
        base: "main",
        mergeState: "merged",
        cleanup: "offered",
        progress: { done: 1, total: 2, needsYou: 1, dropped: 1 },
      },
    });
    expect(roots.find((root) => root.id === plain.root.id)).toEqual({
      id: plain.root.id,
      title: "Chat",
      repo: { path: "/elsewhere", baseBranch: "", baseSha: "" },
      createdAt: 5,
      lastActivityAt: 5,
      threadCount: 1,
      statusCounts: { idle: 1 },
      projectId: "p2",
    });
  });

  it("keeps only the asked project's trees and marks archived and closed trees", async () => {
    const { store, rows, feature, plain } = await twoTrees();
    store.transaction((tx) => rows.setArchived(tx, plain.tree.id, true));
    const graph = buildPiGraph(rows, {
      closedOf: (rootId) =>
        rootId === feature.root.id
          ? { rootId, outcome: "abandoned" as const, reason: null, at: 9 }
          : undefined,
    });
    const readers = { git: () => undefined, feature: () => undefined };

    expect(piRootSummaries(rows, graph, readers, { projectId: "p1" })).toEqual([
      expect.objectContaining({
        id: feature.root.id,
        closed: expect.objectContaining({ outcome: "abandoned" }),
      }),
    ]);
    expect(piRootSummaries(rows, graph, readers, { projectId: "p2" })).toEqual([
      expect.objectContaining({ id: plain.root.id, archived: true }),
    ]);
  });
});
