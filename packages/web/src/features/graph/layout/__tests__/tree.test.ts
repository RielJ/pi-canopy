import { describe, expect, it } from "vitest";
import { type PlacedNode, treeLines } from "../tree";

const node = (id: string, parentId: string | null = "head", afterId?: string): PlacedNode => ({
  id,
  parentId,
  ...(afterId === undefined ? {} : { afterId }),
});
const HEAD = node("head", null);

const above = (args: Parameters<typeof treeLines>[0]): Record<string, string> =>
  Object.fromEntries(treeLines(args).map(({ source, target }) => [target, source]));

describe("treeLines", () => {
  it("puts a node below the one it comes after, else below its lead", () => {
    const nodes = [HEAD, node("a"), node("b", "head", "a"), node("a1", "a"), node("c")];
    expect(above({ nodes })).toEqual({ a: "head", b: "a", a1: "a", c: "head" });
  });

  it("goes up to the nearest shown node when the one above is hidden", () => {
    const nodes = [
      HEAD,
      node("a"),
      node("b", "head", "a"),
      node("c", "head", "b"),
      node("d", "head", "c"),
    ];
    const without = (...hidden: string[]) =>
      above({ nodes, isShown: (id) => !hidden.includes(id) }).d;
    expect(without("c")).toBe("b");
    expect(without("c", "b", "a")).toBe("head");
    expect(without("c", "b", "a", "head")).toBeUndefined();
    // One the page was never sent.
    expect(above({ nodes: [HEAD, node("e", "head", "gone")] })).toEqual({ e: "head" });
  });

  it("gives a loop in bad data one line per node, all up to the HEAD", () => {
    const nodes = [HEAD, node("a", "head", "b"), node("b", "head", "a")];
    expect(above({ nodes })).toEqual({ a: "b", b: "head" });
  });
});
