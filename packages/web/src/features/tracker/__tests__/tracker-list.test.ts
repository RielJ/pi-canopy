import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";
import { describe, expect, it } from "vitest";
import {
  clearTrackerFilters,
  compactTrackerSearch,
  facetCounts,
  filterTrackerRows,
  isFiltered,
  kindSummary,
  pruneSelection,
  sortTrackerRows,
  statusCounts,
  trackerFilter,
  trackerTokens,
  type TrackerSearch,
  validateTrackerSearch,
} from "../tracker-list";

function row(item: Pick<TaskRow, "id" | "kind" | "state"> & Partial<TaskRow>): TaskRow {
  return {
    projectId: "p",
    slug: item.id,
    title: item.id,
    body: "",
    tags: [],
    blockedBy: [],
    takenBy: null,
    threads: [],
    closed: item.state === "done" || item.state === "dropped" ? item.state : null,
    filedBy: { kind: "user" },
    createdAt: 0,
    updatedAt: 0,
    unblocks: 0,
    ...item,
  };
}

const agent = { kind: "thread", threadId: "t1" } as const;

const ROWS: TaskRow[] = [
  row({ id: "b-old", kind: "bug", state: "ready", createdAt: 1, tags: ["sync"], priority: "low" }),
  row({ id: "b-new", kind: "bug", state: "taken", createdAt: 5, priority: "urgent" }),
  row({
    id: "b-key",
    kind: "bug",
    state: "ready",
    createdAt: 0,
    unblocks: 2,
    tags: ["sync"],
    filedBy: agent,
  }),
  row({ id: "q", kind: "question", state: "waiting", tags: ["sync", "auth"], priority: "high" }),
  row({ id: "f-done", kind: "feature", state: "done", updatedAt: 9 }),
  row({ id: "f-drop", kind: "feature", state: "dropped", tags: ["auth"], filedBy: agent }),
];

const ids = (search: TrackerSearch) =>
  filterTrackerRows(ROWS, trackerFilter(search)).map((r) => r.id);

describe("tracker filters", () => {
  it("splits Open and Closed (SP-1)", () => {
    expect(ids({})).toEqual(["b-old", "b-new", "b-key", "q"]);
    expect(ids({ status: "closed" })).toEqual(["f-done", "f-drop"]);
  });

  it("filters each dropdown alone, OR within one (SP-2, SP-3)", () => {
    expect(ids({ state: ["ready"] })).toEqual(["b-old", "b-key"]);
    expect(ids({ state: ["taken", "waiting"] })).toEqual(["b-new", "q"]);
    expect(ids({ kind: ["question"] })).toEqual(["q"]);
    expect(ids({ kind: ["bug", "question"] })).toEqual(["b-old", "b-new", "b-key", "q"]);
    expect(ids({ priority: ["urgent", "high"] })).toEqual(["b-new", "q"]);
    expect(ids({ priority: ["none"] })).toEqual(["b-key"]);
    expect(ids({ filed: "agents" })).toEqual(["b-key"]);
    expect(ids({ filed: "you" })).toEqual(["b-old", "b-new", "q"]);
    expect(ids({ status: "closed", filed: "agents" })).toEqual(["f-drop"]);
    expect(ids({ q: "B-NEW" })).toEqual(["b-new"]);
  });

  it("ANDs across dropdowns, and every selected tag must match (SP-3)", () => {
    expect(ids({ kind: ["bug"], priority: ["low", "none"] })).toEqual(["b-old", "b-key"]);
    expect(ids({ kind: ["bug"], state: ["ready"], filed: "you" })).toEqual(["b-old"]);
    expect(ids({ tag: ["sync"] })).toEqual(["b-old", "b-key", "q"]);
    expect(ids({ tag: ["sync", "auth"] })).toEqual(["q"]);
  });

  it("counts Open and Closed under the other filters; Closed ignores State", () => {
    expect(statusCounts(ROWS, trackerFilter({}))).toEqual({ open: 4, closed: 2 });
    expect(statusCounts(ROWS, trackerFilter({ tag: ["auth"] }))).toEqual({ open: 1, closed: 1 });
    expect(statusCounts(ROWS, trackerFilter({ state: ["ready"] }))).toEqual({
      open: 2,
      closed: 2,
    });
  });

  it("counts each dropdown's options under the other filters, not its own", () => {
    const counts = facetCounts(ROWS, trackerFilter({ kind: ["bug"], state: ["ready"] }));
    expect(counts.states).toEqual({ ready: 2, taken: 1, waiting: 0 });
    expect(counts.kinds).toEqual({ bug: 2, question: 0, feature: 0 });
    expect(counts.priorities).toEqual({ urgent: 0, high: 0, medium: 0, low: 1, none: 1 });
    expect(counts.tags).toEqual([{ tag: "sync", count: 2 }]);
    expect(facetCounts(ROWS, trackerFilter({ state: ["taken"], tag: ["auth"] })).tags).toEqual([
      { tag: "auth", count: 0 },
    ]);
    expect(facetCounts(ROWS, trackerFilter({})).tags).toEqual([
      { tag: "sync", count: 3 },
      { tag: "auth", count: 1 },
    ]);
  });
});

describe("tracker sort (SP-4, SP-5)", () => {
  const sorted = (sort: Parameters<typeof sortTrackerRows>[1], rows = ROWS) =>
    sortTrackerRows(rows, sort).map((r) => r.id);
  const ties = [
    row({ id: "b", kind: "bug", state: "ready", createdAt: 3, unblocks: 1, updatedAt: 1 }),
    row({ id: "a", kind: "bug", state: "ready", createdAt: 3, unblocks: 1, updatedAt: 1 }),
    row({ id: "c", kind: "bug", state: "ready", createdAt: 4, unblocks: 1, updatedAt: 1 }),
  ];

  it("sorts newest, oldest and recently updated", () => {
    expect(sorted("newest")).toEqual(["b-new", "b-old", "b-key", "f-done", "f-drop", "q"]);
    expect(sorted("oldest")).toEqual(["b-key", "f-done", "f-drop", "q", "b-old", "b-new"]);
    expect(sorted("updated")[0]).toBe("f-done");
  });

  it("sorts most unblocks and priority with unset last", () => {
    expect(sorted("unblocks")[0]).toBe("b-key");
    expect(sorted("priority")).toEqual(["b-new", "q", "b-old", "b-key", "f-done", "f-drop"]);
  });

  it("breaks ties by newest createdAt, then id, for every sort", () => {
    for (const sort of ["newest", "updated", "unblocks", "priority"] as const)
      expect(sorted(sort, ties)).toEqual(["c", "a", "b"]);
    expect(sorted("oldest", ties)).toEqual(["a", "b", "c"]);
  });
});

describe("tracker URL (SP-7, SP-8)", () => {
  const empty = {
    q: undefined,
    status: undefined,
    state: undefined,
    kind: undefined,
    priority: undefined,
    tag: undefined,
    filed: undefined,
    sort: undefined,
    task: undefined,
  };

  it("parses every param, a single value as a list of one, duplicates collapsed", () => {
    expect(
      validateTrackerSearch({
        q: "x",
        state: ["ready", "ready", "taken"],
        kind: "bug",
        priority: ["none", "high"],
        tag: "sync",
        filed: "agents",
        sort: "priority",
        task: "t1",
      }),
    ).toEqual({
      ...empty,
      q: "x",
      state: ["ready", "taken"],
      kind: ["bug"],
      priority: ["none", "high"],
      tag: ["sync"],
      filed: "agents",
      sort: "priority",
      task: "t1",
    });
  });

  it("drops each bad param alone and keeps the rest", () => {
    const bad = {
      status: "open",
      state: "nope",
      kind: ["bug", "chore"],
      priority: "critical",
      tag: [""],
      filed: "me",
      sort: "newest",
      task: "",
    };
    for (const [key, value] of Object.entries(bad))
      expect(validateTrackerSearch({ q: "x", [key]: value })).toEqual({ ...empty, q: "x" });
  });

  it("maps legacy state chips: done opens Closed, an open state selects it", () => {
    expect(validateTrackerSearch({ state: "done" })).toMatchObject({
      status: "closed",
      state: undefined,
    });
    expect(validateTrackerSearch({ state: "waiting", tag: "sync" })).toMatchObject({
      status: undefined,
      state: ["waiting"],
      tag: ["sync"],
    });
    expect(validateTrackerSearch({ status: "closed", state: "ready" }).state).toBeUndefined();
  });

  it("leaves defaults and empties out of the URL", () => {
    expect(
      compactTrackerSearch({ q: " ", state: [], kind: ["bug"], tag: [], sort: undefined }),
    ).toEqual({ kind: ["bug"] });
    expect(compactTrackerSearch({ status: "closed", state: ["ready"], task: "t" })).toEqual({
      status: "closed",
      task: "t",
    });
  });
});

describe("tracker tokens and selection", () => {
  it("shows no tokens on the default view and one per filter otherwise (SP-6)", () => {
    expect(trackerTokens({})).toEqual([]);
    expect(trackerTokens({ sort: "oldest", status: "closed" })).toEqual([]);
    const tokens = trackerTokens({
      state: ["ready"],
      kind: ["bug", "feature"],
      priority: ["none"],
      tag: ["e2e"],
      filed: "you",
    });
    expect(tokens.map((t) => t.label)).toEqual([
      "State: Ready",
      "Kind: Bug",
      "Kind: Feature",
      "Priority: No priority",
      "#e2e",
      "Filed by: You",
    ]);
    expect(tokens[1]?.search.kind).toEqual(["feature"]);
    expect(tokens[5]?.search.filed).toBeUndefined();
  });

  it("clears filters, keeping status and sort unless reset", () => {
    const search = { status: "closed", sort: "oldest", kind: ["bug"], q: "x", task: "t" } as const;
    expect(clearTrackerFilters(search)).toEqual({ task: "t", sort: "oldest", status: "closed" });
    expect(clearTrackerFilters(search, { resetStatus: true })).toEqual({
      task: "t",
      sort: "oldest",
    });
    expect(isFiltered({ sort: "oldest" })).toBe(false);
    expect(isFiltered({ status: "closed" })).toBe(true);
    expect(isFiltered({ q: "x" })).toBe(true);
  });

  it("keeps only selected seeds still in view (SP-23)", () => {
    const selected = new Set(["b-old", "q"]);
    expect(pruneSelection(selected, ROWS)).toBe(selected);
    expect([...pruneSelection(selected, [{ id: "q" }])]).toEqual(["q"]);
  });

  it("summarises open tasks per kind (SP-11)", () => {
    expect(kindSummary(ROWS)).toBe("3 bugs · 1 question");
  });
});
