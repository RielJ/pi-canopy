import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { describe, expect, it } from "vitest";
import {
  chipCounts,
  filterTrackerRows,
  groupTrackerRows,
  kindSummary,
  tagCounts,
  validateTrackerSearch,
} from "./tracker-list";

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

const ROWS: TaskRow[] = [
  row({ id: "b-old", kind: "bug", state: "ready", createdAt: 1, tags: ["sync"] }),
  row({ id: "b-new", kind: "bug", state: "taken", createdAt: 5 }),
  row({ id: "b-key", kind: "bug", state: "ready", createdAt: 0, unblocks: 2, tags: ["sync"] }),
  row({ id: "q", kind: "question", state: "waiting", tags: ["sync", "auth"] }),
  row({ id: "f-done", kind: "feature", state: "done" }),
  row({ id: "f-drop", kind: "feature", state: "dropped", tags: ["auth"] }),
];

const ALL = { chip: "open", tags: [], q: "" } as const;

describe("tracker list", () => {
  it("counts each state chip, with Done N holding done and dropped", () => {
    expect(chipCounts(ROWS, { tags: [], q: "" })).toEqual({
      open: 4,
      ready: 2,
      taken: 1,
      waiting: 1,
      done: 2,
    });
    expect(chipCounts(ROWS, { tags: ["auth"], q: "" })).toMatchObject({ open: 1, done: 1 });
  });

  it("filters by chip, every selected tag and the search", () => {
    const ids = (filter: Parameters<typeof filterTrackerRows>[1]) =>
      filterTrackerRows(ROWS, filter).map((r) => r.id);
    expect(ids({ ...ALL, chip: "done" })).toEqual(["f-done", "f-drop"]);
    expect(ids({ ...ALL, tags: ["sync"] })).toEqual(["b-old", "b-key", "q"]);
    expect(ids({ ...ALL, tags: ["sync", "auth"] })).toEqual(["q"]);
    expect(ids({ ...ALL, q: "B-NEW" })).toEqual(["b-new"]);
  });

  it("counts tags in the chosen chip, most used first, keeping selected tags at zero", () => {
    expect(tagCounts(ROWS, ALL)).toEqual([
      { tag: "sync", count: 3 },
      { tag: "auth", count: 1 },
    ]);
    expect(tagCounts(ROWS, { ...ALL, chip: "taken", tags: ["auth"] })).toEqual([
      { tag: "auth", count: 0 },
    ]);
  });

  it("groups by kind, most unblocked first, then newest", () => {
    const groups = groupTrackerRows(filterTrackerRows(ROWS, ALL));
    expect(groups.map((g) => [g.label, g.rows.map((r) => r.id)])).toEqual([
      ["Bugs", ["b-key", "b-new", "b-old"]],
      ["Questions", ["q"]],
    ]);
  });

  it("summarises open tasks per kind", () => {
    expect(kindSummary(ROWS)).toBe("3 bugs · 1 question");
  });

  it("drops a bad search param and keeps the rest", () => {
    expect(validateTrackerSearch({ state: "nope", tag: "sync", q: "x" })).toEqual({
      q: "x",
      state: undefined,
      tag: ["sync"],
      task: undefined,
    });
  });
});
