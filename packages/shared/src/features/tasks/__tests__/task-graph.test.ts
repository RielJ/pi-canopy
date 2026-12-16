import { describe, expect, it } from "vitest";
import type { Task } from "../task";
import {
  deriveTaskState,
  findBlockerCycle,
  findDuplicateTasks,
  matchesTaskQuery,
  slugifyTaskTitle,
  titleSimilarity,
  toTaskRows,
  unblocksCount,
} from "../task-graph";

function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    projectId: "p1",
    slug: id,
    title: `Task ${id}`,
    body: "",
    kind: "bug",
    tags: [],
    blockedBy: [],
    takenBy: null,
    threads: [],
    closed: null,
    filedBy: { kind: "user" },
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

describe("deriveTaskState (FR-T2)", () => {
  const closedOf = (map: Record<string, Task["closed"]>) => (id: string) => map[id];

  it("is ready, taken, done or dropped from its own fields", () => {
    expect(deriveTaskState(task("a"), closedOf({}))).toBe("ready");
    expect(deriveTaskState(task("a", { takenBy: "t1" }), closedOf({}))).toBe("taken");
    expect(deriveTaskState(task("a", { closed: "done" }), closedOf({}))).toBe("done");
    expect(deriveTaskState(task("a", { closed: "dropped" }), closedOf({}))).toBe("dropped");
  });

  it("waits while a blocker is open or dropped, not once it is done", () => {
    const t = task("a", { blockedBy: ["b"] });
    expect(deriveTaskState(t, closedOf({ b: null }))).toBe("waiting");
    expect(deriveTaskState(t, closedOf({ b: "dropped" }))).toBe("waiting");
    expect(deriveTaskState(t, closedOf({ b: "done" }))).toBe("ready");
  });

  it("checks closed before blockers and blockers before taken", () => {
    const blocked = { blockedBy: ["b"], takenBy: "t1" };
    expect(deriveTaskState(task("a", blocked), closedOf({ b: null }))).toBe("waiting");
    expect(deriveTaskState(task("a", { ...blocked, closed: "done" }), closedOf({ b: null }))).toBe(
      "done",
    );
  });

  it("ignores a blocker id with no task", () => {
    expect(deriveTaskState(task("a", { blockedBy: ["gone"] }), closedOf({}))).toBe("ready");
  });
});

describe("unblocksCount and toTaskRows (FR-T7)", () => {
  it("counts open direct dependents only", () => {
    const tasks = [
      task("a"),
      task("b", { blockedBy: ["a"] }),
      task("c", { blockedBy: ["a"], closed: "done" }),
      task("d", { blockedBy: ["b"] }),
    ];
    expect(unblocksCount("a", tasks)).toBe(1);
    expect(toTaskRows(tasks).map((r) => [r.id, r.state, r.unblocks])).toEqual([
      ["a", "ready", 1],
      ["b", "waiting", 1],
      ["c", "done", 0],
      ["d", "waiting", 0],
    ]);
  });
});

describe("findBlockerCycle (FR-T6)", () => {
  it("refuses self, direct and transitive cycles", () => {
    const tasks = [task("a"), task("b", { blockedBy: ["a"] }), task("c", { blockedBy: ["b"] })];
    expect(findBlockerCycle(tasks, "a", "a")).toEqual(["a", "a"]);
    expect(findBlockerCycle(tasks, "a", "b")).toEqual(["a", "b", "a"]);
    expect(findBlockerCycle(tasks, "a", "c")).toEqual(["a", "c", "b", "a"]);
  });

  it("allows a link that closes no cycle, including a diamond", () => {
    const tasks = [
      task("a"),
      task("b", { blockedBy: ["a"] }),
      task("c", { blockedBy: ["a"] }),
      task("d", { blockedBy: ["b"] }),
    ];
    expect(findBlockerCycle(tasks, "d", "c")).toBeNull();
    expect(findBlockerCycle(tasks, "c", "b")).toBeNull();
  });
});

describe("slugifyTaskTitle", () => {
  it("makes kebab-case and drops accents and punctuation", () => {
    expect(slugifyTaskTitle("A chain of ++ copies every café string!", new Set())).toBe(
      "a-chain-of-copies-every-cafe-string",
    );
  });

  it("appends -2, -3 on a collision", () => {
    expect(slugifyTaskTitle("Login fails", new Set(["login-fails"]))).toBe("login-fails-2");
    expect(slugifyTaskTitle("Login fails", new Set(["login-fails", "login-fails-2"]))).toBe(
      "login-fails-3",
    );
  });

  it("cuts long titles at a word boundary under 60 characters", () => {
    const slug = slugifyTaskTitle(`${"word ".repeat(40)}end`, new Set());
    expect(slug.length).toBeLessThanOrEqual(60);
    expect(slug.endsWith("-")).toBe(false);
  });

  it("falls back to task for a title with no letters or digits", () => {
    expect(slugifyTaskTitle("!!!", new Set())).toBe("task");
  });
});

describe("matchesTaskQuery (FR-R3)", () => {
  const t = task("a", {
    title: "Graph cards overlap",
    slug: "graph-cards-overlap",
    tags: ["layout"],
    body: "Seen on Safari only.",
  });

  it("matches title, slug, tag and body, ignoring case", () => {
    for (const q of ["CARDS", "cards-overlap", "layout", "safari", ""]) {
      expect(matchesTaskQuery(t, q)).toBe(true);
    }
    expect(matchesTaskQuery(t, "firefox")).toBe(false);
  });
});

describe("duplicate matching (FR-A2)", () => {
  it("scores near-identical titles high and unrelated ones low", () => {
    expect(titleSimilarity("Graph cards overlap on resize", "graph card overlaps on resize")).toBe(
      1,
    );
    expect(titleSimilarity("Graph cards overlap", "Login token expires early")).toBe(0);
  });

  it("returns open near-duplicates closest first and skips closed tasks", () => {
    const tasks = [
      task("a", { title: "Graph cards overlap when the window resizes" }),
      task("b", { title: "Graph cards overlap on resize" }),
      task("c", { title: "Graph cards overlap on resize", closed: "done" }),
      task("d", { title: "Login token expires early" }),
    ];
    expect(findDuplicateTasks("Graph cards overlap on resize", tasks).map((t) => t.id)).toEqual([
      "b",
      "a",
    ]);
  });

  it("does not flag titles that share only one word", () => {
    expect(
      findDuplicateTasks("Graph search is slow", [task("a", { title: "Graph layout jumps" })]),
    ).toEqual([]);
  });
});
