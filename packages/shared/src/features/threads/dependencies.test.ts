import { describe, expect, it } from "vitest";
import {
  findDependencyCycle,
  formatDependsOnError,
  resolveDependsOnTitles,
  validateDependsOn,
  type DependencyNode,
} from "./index";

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

describe("validateDependsOn", () => {
  // One fork group: a ← b ← c (c depends on b, b depends on a), and d alone.
  const group = [node("a"), node("b", "a"), node("c", "b"), node("d")];

  it("accepts an empty list", () => {
    expect(validateDependsOn({ threadId: "a", dependsOn: [], siblings: group })).toEqual({
      ok: true,
    });
  });

  it("accepts siblings that form no cycle", () => {
    expect(validateDependsOn({ threadId: "d", dependsOn: ["a", "c"], siblings: group })).toEqual({
      ok: true,
    });
  });

  it("accepts a diamond", () => {
    // d depends on b and c, which both reach a.
    const siblings = [node("a"), node("b", "a"), node("c", "a"), node("d")];
    expect(validateDependsOn({ threadId: "d", dependsOn: ["b", "c"], siblings })).toEqual({
      ok: true,
    });
  });

  it("accepts a new branch that is not in the group yet", () => {
    expect(validateDependsOn({ threadId: "new", dependsOn: ["c"], siblings: group })).toEqual({
      ok: true,
    });
  });

  it("rejects a self-dependency as a cycle", () => {
    expect(validateDependsOn({ threadId: "a", dependsOn: ["a"], siblings: group })).toEqual({
      ok: false,
      error: { kind: "cycle", cycle: ["a", "a"] },
    });
  });

  it("rejects a 2-cycle", () => {
    // b already depends on a.
    expect(validateDependsOn({ threadId: "a", dependsOn: ["b"], siblings: group })).toEqual({
      ok: false,
      error: { kind: "cycle", cycle: ["a", "b", "a"] },
    });
  });

  it("rejects a 3-cycle", () => {
    // c → b → a already, so a → c closes the loop.
    expect(validateDependsOn({ threadId: "a", dependsOn: ["c"], siblings: group })).toEqual({
      ok: false,
      error: { kind: "cycle", cycle: ["a", "c", "b", "a"] },
    });
  });

  it("judges the new list, not the stored one", () => {
    // b stops depending on a, so a may now depend on b.
    const siblings = [node("a"), node("b", "a")];
    expect(validateDependsOn({ threadId: "b", dependsOn: [], siblings })).toEqual({ ok: true });
    const afterPatch = [node("a"), node("b")];
    expect(validateDependsOn({ threadId: "a", dependsOn: ["b"], siblings: afterPatch })).toEqual({
      ok: true,
    });
  });

  it("rejects ids outside the fork group (sibling restriction)", () => {
    expect(
      validateDependsOn({ threadId: "a", dependsOn: ["d", "x", "y"], siblings: group }),
    ).toEqual({ ok: false, error: { kind: "not_sibling", ids: ["x", "y"] } });
  });

  it("rejects a dependency on the parent or a thread in another group", () => {
    // `p` is the parent (or a branch of another group): not in `group`.
    expect(validateDependsOn({ threadId: "a", dependsOn: ["p"], siblings: group })).toEqual({
      ok: false,
      error: { kind: "not_sibling", ids: ["p"] },
    });
  });

  it("rejects a new branch that depends on itself", () => {
    expect(validateDependsOn({ threadId: "new", dependsOn: ["new"], siblings: group })).toEqual({
      ok: false,
      error: { kind: "cycle", cycle: ["new", "new"] },
    });
  });

  it("rejects duplicates", () => {
    expect(
      validateDependsOn({ threadId: "d", dependsOn: ["a", "b", "a"], siblings: group }),
    ).toEqual({ ok: false, error: { kind: "duplicate", ids: ["a"] } });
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
    expect(formatDependsOnError({ kind: "not_sibling", ids: ["x"] })).toBe(
      "dependsOn must name siblings in the same fork group; not siblings: x",
    );
    expect(formatDependsOnError({ kind: "duplicate", ids: ["a"] })).toBe(
      "dependsOn lists a thread more than once: a",
    );
  });
});
