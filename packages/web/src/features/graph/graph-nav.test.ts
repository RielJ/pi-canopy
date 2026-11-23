import { describe, expect, it } from "vitest";
import { graphEdge } from "@/mocks/graph-mock";
import { lineageOf, nextInDirection } from "./graph-nav";

describe("lineageOf", () => {
  // a → b → d, a → c, and c depends on b (b ⇢ c).
  const edges = [
    graphEdge("parent", "a", "b"),
    graphEdge("parent", "b", "d"),
    graphEdge("parent", "a", "c"),
    graphEdge("dependency", "b", "c"),
  ];

  it("takes ancestors and descendants through parent and dependency edges", () => {
    expect([...lineageOf("b", edges)].toSorted()).toEqual(["a", "b", "c", "d"]);
  });

  it("leaves out siblings", () => {
    expect([...lineageOf("d", edges)].toSorted()).toEqual(["a", "b", "d"]);
  });
});

describe("nextInDirection", () => {
  //    a
  //  b   c
  //  d
  const positions = new Map([
    ["a", { x: 150, y: 0 }],
    ["b", { x: 0, y: 200 }],
    ["c", { x: 300, y: 200 }],
    ["d", { x: 0, y: 400 }],
  ]);

  it("moves to the nearest card in the cone of the arrow", () => {
    expect(nextInDirection({ from: "b", direction: "right", positions })).toBe("c");
    expect(nextInDirection({ from: "c", direction: "left", positions })).toBe("b");
    expect(nextInDirection({ from: "b", direction: "down", positions })).toBe("d");
    expect(nextInDirection({ from: "b", direction: "up", positions })).toBe("a");
  });

  it("prefers a card in the same row over a nearer one a row down", () => {
    // Positions from the mock docs graph at a 280 px column and 160 px row pitch.
    const row = new Map([
      ["from", { x: 0, y: 0 }],
      ["diagonal", { x: 250, y: 160 }],
      ["same-row", { x: 600, y: 0 }],
    ]);
    expect(nextInDirection({ from: "from", direction: "right", positions: row })).toBe("same-row");
  });

  it("stays put when nothing lies that way", () => {
    expect(nextInDirection({ from: "a", direction: "up", positions })).toBeUndefined();
    expect(nextInDirection({ from: "missing", direction: "up", positions })).toBeUndefined();
  });
});
