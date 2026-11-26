/** Loop factory FR-P4, FR-P5: lists, graph and next rows scoped to one project; needs-you counts. */
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { describe, expect, it } from "vitest";
import { buildNextRows } from "@/features/next/next-rows";
import { buildGraph, scopeGraph } from "@/features/sync/graph";
import { fakeProjection, fakeThread } from "./testing";
import { listTracker } from "./tracker";
import { inScope, listRoots, listThreads, needsYouByProject } from "./views";

const repo = (path: string) => ({ path, baseBranch: "main", baseSha: "a".repeat(40) });

// Project alpha owns roots 100 and 300; beta owns 200; root 400 predates projects.
const projection = fakeProjection(
  [
    fakeThread("100", {
      kind: "head",
      rootId: "100",
      parentId: null,
      projectId: "alpha",
      repo: repo("/a"),
    }),
    fakeThread("101", { rootId: "100", parentId: "100" }),
    fakeThread("102", { rootId: "100", parentId: "100", archived: true }),
    fakeThread("200", {
      kind: "head",
      rootId: "200",
      parentId: null,
      projectId: "beta",
      repo: repo("/b"),
    }),
    fakeThread("201", { rootId: "200", parentId: "200" }),
    fakeThread("300", {
      kind: "head",
      rootId: "300",
      parentId: null,
      projectId: "alpha",
      repo: repo("/a"),
    }),
    fakeThread("301", { rootId: "300", parentId: "300", deletedAt: 1 }),
    fakeThread("400", { kind: "head", rootId: "400", parentId: null, repo: repo("/old") }),
    fakeThread("401", { rootId: "400", parentId: "400" }),
  ],
  {
    "101": { kind: "needs_you", cause: "ask_user" },
    // Archived and deleted threads never count.
    "102": { kind: "needs_you", cause: "ask_user" },
    "301": { kind: "needs_you", cause: "ask_user" },
    "300": { kind: "needs_you", cause: "turn_finished" },
    "201": { kind: "needs_you", cause: "merge_conflict" },
    "401": { kind: "needs_you", cause: "ask_user" },
  },
);
const global = () => defaultRunSettingsView();
const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id).toSorted();

describe("project scope (FR-P4)", () => {
  it("matches a thread by its root's projectId, and a pre-LF root by none", () => {
    const thread = (id: string) => {
      const found = projection.thread(id);
      if (found === undefined) throw new Error(`missing ${id}`);
      return found;
    };
    expect(inScope(projection, thread("101"), { projectId: "alpha" })).toBe(true);
    expect(inScope(projection, thread("201"), { projectId: "alpha" })).toBe(false);
    expect(inScope(projection, thread("401"), { projectId: "alpha" })).toBe(false);
    expect(inScope(projection, thread("401"), {})).toBe(true);
    expect(inScope(projection, thread("101"), { projectId: "alpha", rootId: "300" })).toBe(false);
  });

  it("filters roots, threads and tracker rows by projectId", () => {
    expect(ids(listRoots(projection, { projectId: "alpha" }))).toEqual(["100", "300"]);
    expect(ids(listRoots(projection, { projectId: "beta" }))).toEqual(["200"]);
    expect(ids(listRoots(projection))).toEqual(["100", "200", "300", "400"]);

    expect(ids(listThreads(projection, { projectId: "alpha" }, global))).toEqual([
      "100",
      "101",
      "300",
    ]);
    expect(ids(listThreads(projection, { projectId: "beta" }, global))).toEqual(["200", "201"]);
    expect(ids(listThreads(projection, { projectId: "alpha", archived: true }, global))).toEqual([
      "100",
      "101",
      "102",
      "300",
    ]);

    expect(ids(listTracker(projection, { projectId: "alpha" }))).toEqual(["100", "101", "300"]);
    expect(ids(listTracker(projection, { projectId: "beta", rootId: "200" }))).toEqual([
      "200",
      "201",
    ]);
  });

  it("filters next rows by projectId", () => {
    const plans = { all: () => [] };
    const ids = (rows: readonly { threadId: string }[]) =>
      rows.map((row) => row.threadId).toSorted();
    expect(ids(buildNextRows(projection, plans, { projectId: "alpha" }))).toEqual(["101", "300"]);
    expect(ids(buildNextRows(projection, plans, { projectId: "beta" }))).toEqual(["201"]);
    expect(ids(buildNextRows(projection, plans))).toEqual(["101", "201", "300", "401"]);
  });

  it("keeps only the graph nodes and edges of the kept roots", () => {
    const graph = buildGraph(projection, { modelShortName: () => "m" });
    const alpha = scopeGraph(
      graph,
      undefined,
      (rootId) => projection.thread(rootId)?.doc.projectId === "alpha",
    );
    expect([...alpha.nodes.keys()].toSorted()).toEqual(["100", "101", "102", "300"]);
    expect([...alpha.edges.values()].every((edge) => alpha.nodes.has(edge.source))).toBe(true);
    expect(scopeGraph(graph, undefined)).toBe(graph);
  });
});

describe("projectId on rows (AC-P1)", () => {
  it("carries the root's projectId on root and chat rows, and none for a pre-LF root", () => {
    const roots = new Map(listRoots(projection).map((root) => [root.id, root.projectId]));
    expect(Object.fromEntries(roots)).toEqual({
      "100": "alpha",
      "200": "beta",
      "300": "alpha",
      "400": undefined,
    });
    expect(listRoots(projection).find((root) => root.id === "400")).not.toHaveProperty("projectId");
  });

  it("flags a root whose HEAD is archived, and no other", () => {
    const archived = fakeProjection([
      fakeThread("500", { kind: "head", rootId: "500", parentId: null, repo: repo("/c") }),
      fakeThread("600", {
        kind: "head",
        rootId: "600",
        parentId: null,
        repo: repo("/c"),
        archived: true,
      }),
    ]);
    const flags = listRoots(archived).map((root) => [root.id, root.archived]);
    expect(flags.toSorted()).toEqual([
      ["500", undefined],
      ["600", true],
    ]);
    const rows = listThreads(projection, {}, global);
    const row = (id: string) => rows.find((r) => r.id === id);
    expect(row("101")?.projectId).toBe("alpha");
    expect(row("201")?.projectId).toBe("beta");
    expect(row("401")).not.toHaveProperty("projectId");
  });
});

describe("needs-you counts (FR-P5)", () => {
  it("counts live, unarchived needs_you threads per project", () => {
    expect(Object.fromEntries(needsYouByProject(projection))).toEqual({ alpha: 2, beta: 1 });
  });
});
