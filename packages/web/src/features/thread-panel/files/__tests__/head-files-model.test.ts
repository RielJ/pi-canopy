import { graphNode } from "@/mocks/graph-mock";
import { describe, expect, it } from "vitest";
import {
  buildNodesIn,
  descendantGroups,
  groupLabel,
  groupsWithChanges,
  type NodeGroup,
} from "../head-files-model";

const head = graphNode("head", { parentId: null, mode: "discuss", number: 1 });
const sub = graphNode("sub", { parentId: "head", mode: "discuss", number: 2, title: "Sub-head" });
const a = graphNode("a", { parentId: "head", mode: "build", number: 4, title: "A" });
const b = graphNode("b", { parentId: "sub", mode: "build", number: 3, title: "B" });
const c = graphNode("c", { parentId: "sub", mode: "build", number: 5, title: "C" });
const other = graphNode("other", { parentId: null, mode: "build", number: 1 });

function ids(groups: readonly NodeGroup[]): unknown[] {
  return groups.map((group) =>
    group.children.length === 0 ? group.node.id : [group.node.id, ids(group.children)],
  );
}

describe("descendantGroups", () => {
  it("nests every node under its parent in tree-number order and skips other trees", () => {
    const groups = descendantGroups([c, a, other, b, head, sub], "head");
    expect(ids(groups)).toEqual([["sub", ["b", "c"]], "a"]);
    expect(buildNodesIn(groups).map((node) => node.id)).toEqual(["b", "c", "a"]);
  });

  it("survives a parent cycle", () => {
    const x = graphNode("x", { parentId: "y" });
    const y = graphNode("y", { parentId: "x" });
    expect(ids(descendantGroups([x, y], "x"))).toEqual(["y"]);
  });
});

describe("groupsWithChanges", () => {
  it("keeps a group with changes of its own or below it and drops the rest", () => {
    const groups = descendantGroups([head, sub, a, b, c], "head");
    expect(ids(groupsWithChanges(groups, (node) => node.id === "c"))).toEqual([["sub", ["c"]]]);
    expect(groupsWithChanges(groups, () => false)).toEqual([]);
  });
});

describe("groupLabel", () => {
  it("puts the tree number before the title", () => {
    expect(groupLabel(b)).toBe("#3 B");
    expect(groupLabel(graphNode("n", { title: "No number", number: undefined }))).toBe("No number");
  });
});
