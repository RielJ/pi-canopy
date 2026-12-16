import { describe, expect, it } from "vitest";
import {
  findDependencyCycle,
  formatDependsOnError,
  resolveDependsOnTitles,
  validateDependsOn,
  type DependencyNode,
  type DependencyThread,
} from "../dependencies";

const node = (id: string, ...dependsOn: string[]): DependencyNode => ({ id, dependsOn });

describe("findDependencyCycle", () => {
  it("returns null for no nodes", () => {
    expect(findDependencyCycle([])).toBeNull();
  });

  it("finds a self-dependency", () => {
    expect(findDependencyCycle([node("a", "a")])).toEqual(["a", "a"]);
  });

  it("finds a 2-cycle", () => {
    expect(findDependencyCycle([node("a", "b"), node("b", "a")])).toEqual(["a", "b", "a"]);
  });

  it("finds a 3-cycle", () => {
    expect(findDependencyCycle([node("a", "b"), node("b", "c"), node("c", "a")])).toEqual([
      "a",
      "b",
      "c",
      "a",
    ]);
  });

  it("finds a cycle that does not include the first node", () => {
    expect(findDependencyCycle([node("a", "b"), node("b", "c"), node("c", "b")])).toEqual([
      "b",
      "c",
      "b",
    ]);
  });

  it("accepts a diamond, which shares a dependency but has no cycle", () => {
    // d depends on b and c, both depend on a.
    const diamond = [node("d", "b", "c"), node("b", "a"), node("c", "a"), node("a")];
    expect(findDependencyCycle(diamond)).toBeNull();
  });

  it("accepts a chain", () => {
    expect(findDependencyCycle([node("c", "b"), node("b", "a"), node("a")])).toBeNull();
  });

  it("ignores ids that are not nodes", () => {
    expect(findDependencyCycle([node("a", "elsewhere")])).toBeNull();
  });
});

describe("validateDependsOn (FR-11)", () => {
  // Root r has children a, b, c; a1 is a's child. b depends on a, c on b. Root s is separate.
  const thread = (
    id: string,
    parentId: string | null,
    dependsOn: string[] = [],
    rootId = "r",
  ): DependencyThread => ({ id, rootId, parentId, dependsOn });
  const threads = [
    thread("r", null),
    thread("a", "r"),
    thread("a1", "a"),
    thread("b", "r", ["a"]),
    thread("c", "r", ["b"]),
    thread("s", null, [], "s"),
  ];
  const check = (id: string, dependsOn: string[], all = threads) =>
    validateDependsOn({ thread: { id, rootId: "r" }, dependsOn, threads: all });

  it("accepts an empty list", () => {
    expect(check("a", [])).toEqual({ ok: true });
  });

  it("accepts siblings", () => {
    expect(check("c", ["a", "b"])).toEqual({ ok: true });
  });

  it("accepts a non-sibling in the same root: the parent, a cousin, the root", () => {
    expect(check("a1", ["r", "a", "b"])).toEqual({ ok: true });
  });

  it("accepts a new branch, which is in no list yet", () => {
    expect(check("new", ["a1", "c"])).toEqual({ ok: true });
  });

  it("accepts a diamond", () => {
    expect(check("a1", ["b", "c"])).toEqual({ ok: true });
  });

  it("rejects a self-dependency as a cycle, also for a new branch", () => {
    expect(check("a", ["a"])).toEqual({ ok: false, error: { kind: "cycle", cycle: ["a", "a"] } });
    expect(check("new", ["new"])).toEqual({
      ok: false,
      error: { kind: "cycle", cycle: ["new", "new"] },
    });
  });

  it("rejects a 2-cycle and a 3-cycle", () => {
    expect(check("a", ["b"])).toEqual({
      ok: false,
      error: { kind: "cycle", cycle: ["a", "b", "a"] },
    });
    expect(check("a", ["c"])).toEqual({
      ok: false,
      error: { kind: "cycle", cycle: ["a", "c", "b", "a"] },
    });
  });

  it("finds a cycle through a non-sibling", () => {
    // a1 → c → b → a1 once b depends on a1.
    const linked = threads.map((t) => (t.id === "b" ? thread("b", "r", ["a1"]) : t));
    expect(check("a1", ["c"], linked)).toEqual({
      ok: false,
      error: { kind: "cycle", cycle: ["a1", "c", "b", "a1"] },
    });
  });

  it("judges the new list, not the stored one", () => {
    // b stored depends on a; the patch drops it, so a may depend on b afterwards.
    expect(check("b", [])).toEqual({ ok: true });
    const afterPatch = threads.map((t) => (t.id === "b" ? thread("b", "r") : t));
    expect(check("a", ["b"], afterPatch)).toEqual({ ok: true });
  });

  it("rejects a descendant, at any depth", () => {
    expect(check("r", ["a", "a1"])).toEqual({
      ok: false,
      error: { kind: "descendant", ids: ["a", "a1"] },
    });
    expect(check("a", ["a1"])).toEqual({ ok: false, error: { kind: "descendant", ids: ["a1"] } });
  });

  it("rejects a thread of another root", () => {
    expect(check("a", ["s"])).toEqual({ ok: false, error: { kind: "other_root", ids: ["s"] } });
  });

  it("rejects ids that are not live threads", () => {
    expect(check("a", ["b", "x", "y"])).toEqual({
      ok: false,
      error: { kind: "unknown", ids: ["x", "y"] },
    });
  });

  it("rejects duplicates first", () => {
    expect(check("c", ["a", "x", "a"])).toEqual({
      ok: false,
      error: { kind: "duplicate", ids: ["a"] },
    });
  });
});

describe("resolveDependsOnTitles", () => {
  const siblings = [
    { id: "t1", title: "Schema" },
    { id: "t2", title: "API" },
    { id: "t3", title: "Dup" },
    { id: "t4", title: "Dup" },
  ];

  it("maps titles to ids in order", () => {
    expect(resolveDependsOnTitles({ titles: ["API", "Schema"], siblings })).toEqual({
      ok: true,
      ids: ["t2", "t1"],
    });
  });

  it("rejects unknown titles before ambiguous ones", () => {
    expect(resolveDependsOnTitles({ titles: ["Dup", "Nope"], siblings })).toEqual({
      ok: false,
      error: { kind: "unknown_title", titles: ["Nope"] },
    });
  });

  it("rejects a title two siblings share", () => {
    expect(resolveDependsOnTitles({ titles: ["Dup"], siblings })).toEqual({
      ok: false,
      error: { kind: "ambiguous_title", titles: ["Dup"] },
    });
  });

  it("matches titles exactly", () => {
    expect(resolveDependsOnTitles({ titles: ["api"], siblings }).ok).toBe(false);
  });
});

describe("formatDependsOnError", () => {
  it("names the problem ids", () => {
    expect(formatDependsOnError({ kind: "cycle", cycle: ["a", "b", "a"] })).toBe(
      "dependsOn would create a cycle: a → b → a",
    );
    expect(formatDependsOnError({ kind: "unknown", ids: ["x"] })).toBe(
      "dependsOn names threads that do not exist: x",
    );
    expect(formatDependsOnError({ kind: "other_root", ids: ["x"] })).toBe(
      "dependsOn must name threads under the same root; elsewhere: x",
    );
    expect(formatDependsOnError({ kind: "descendant", ids: ["x"] })).toBe(
      "dependsOn cannot name this thread's own descendants: x",
    );
    expect(formatDependsOnError({ kind: "duplicate", ids: ["a"] })).toBe(
      "dependsOn lists a thread more than once: a",
    );
  });
});
