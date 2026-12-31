/** `cardFacts`: what a card waits on and how many children need you (thread-structure FR-G4, FR-G5). */
import { describe, expect, it } from "vitest";
import type { GraphState } from "@/features/sync/graph-store";
import { graphEdge, graphNode } from "@/mocks/graph-mock";
import { cardFacts, needLines } from "../card-facts";

function state(
  nodes: ReturnType<typeof graphNode>[],
  edges: ReturnType<typeof graphEdge>[],
): GraphState {
  return {
    nodes: new Map(nodes.map((node) => [node.id, node])),
    edges: new Map(edges.map((edge) => [edge.id, edge])),
    trees: new Map(),
    topology: 1,
    loaded: true,
    error: undefined,
    nextRows: [],
  };
}

describe("cardFacts", () => {
  const graph = state(
    [
      graphNode("h"),
      graphNode("a", { parentId: "h", title: "Parser", status: { kind: "building" } }),
      graphNode("b", { parentId: "h", title: "Lexer", status: { kind: "done" } }),
      graphNode("c", { parentId: "h", status: { kind: "needs_you", cause: "ask_user" } }),
      graphNode("d", { parentId: "h", status: { kind: "needs_you", cause: "turn_finished" } }),
      graphNode("w", { parentId: "a", title: "Wire-up", status: { kind: "waiting_on_sibling" } }),
    ],
    [
      graphEdge("parent", "h", "a"),
      graphEdge("dependency", "a", "w"),
      graphEdge("dependency", "b", "w"),
    ],
  );

  it("names only the dependencies that are not Done", () => {
    expect(cardFacts(graph, "w").waitingOn).toEqual(["a"]);
  });

  it("counts settled and total dependencies for Waiting n/m", () => {
    expect(cardFacts(graph, "w")).toMatchObject({ waitSettled: 1, waitTotal: 2 });
  });

  it("no longer waits on a working node that handed its thing over", () => {
    const at = (handOver: "open" | "over") =>
      state(
        [
          graphNode("x", { status: { kind: "building" } }),
          graphNode("w", { status: { kind: "waiting_on_sibling" } }),
        ],
        [{ ...graphEdge("dependency", "x", "w"), need: "the red", handOver }],
      );
    expect(cardFacts(at("open"), "w")).toMatchObject({ waitingOn: ["x"], waitSettled: 0 });
    expect(cardFacts(at("open"), "x").unblocks).toEqual(["w"]);
    expect(cardFacts(at("over"), "w")).toMatchObject({ waitingOn: [], waitSettled: 1 });
    expect(cardFacts(at("over"), "x").unblocks).toEqual([]);
  });

  it("counts a dropped dependency as settled and skips one missing from the graph", () => {
    const g = state(
      [
        graphNode("x", { title: "Gone", status: { kind: "dropped" } }),
        graphNode("y", { title: "Open", status: { kind: "idle" } }),
        graphNode("w", { status: { kind: "waiting_on_sibling" } }),
      ],
      [
        graphEdge("dependency", "x", "w"),
        { ...graphEdge("dependency", "y", "w"), need: "the colour file" },
        graphEdge("dependency", "missing", "w"),
      ],
    );
    expect(cardFacts(g, "w")).toMatchObject({ waitingOn: ["y"], waitSettled: 1, waitTotal: 2 });
    expect(needLines(g, "w", ["x", "y", "missing"])).toBe("x Gone\ny Open (the colour file)");
  });

  it("counts the children that need you", () => {
    expect(cardFacts(graph, "h").needsYou).toBe(2);
    expect(cardFacts(graph, "a").needsYou).toBe(0);
  });

  it("returns one shared empty value for a card with nothing to show", () => {
    expect(cardFacts(graph, "c")).toBe(cardFacts(graph, "d"));
    expect(cardFacts(graph, "c")).toMatchObject({ waitingOn: [], waitTotal: 0, unblocks: [] });
  });

  it("returns the same object for the same state, so a selector stays stable", () => {
    expect(cardFacts(graph, "w")).toBe(cardFacts(graph, "w"));
  });
});

/**
 * `unblocks` must name exactly the threads the server counts in `TreeNode.unblocks`
 * (`unblocksOf` in server/src/features/sync/graph.ts); these are its test cases.
 */
describe("cardFacts unblocks (FR-13)", () => {
  const deps = (pairs: [string, string][]) =>
    pairs.map(([source, target]) => graphEdge("dependency", source, target));

  it("lists the threads that depend on it directly, once each, without done threads", () => {
    // 4 depends on 2 and 3; 3 depends on 2 (a diamond); 5 depends on 4 but is done.
    const g = state(
      [
        graphNode("2"),
        graphNode("3"),
        graphNode("4"),
        graphNode("5", { lifecycle: "completed", status: { kind: "done" } }),
      ],
      deps([
        ["2", "3"],
        ["2", "4"],
        ["3", "4"],
        ["4", "5"],
      ]),
    );
    expect(cardFacts(g, "2").unblocks).toEqual(["3", "4"]);
    expect(cardFacts(g, "3").unblocks).toEqual(["4"]);
    expect(cardFacts(g, "4").unblocks).toEqual([]);
  });

  it("does not cascade through a chain or a done thread", () => {
    const g = state(
      [
        graphNode("1"),
        graphNode("2", { lifecycle: "completed", status: { kind: "done" } }),
        graphNode("3"),
      ],
      deps([
        ["1", "2"],
        ["2", "3"],
      ]),
    );
    expect(cardFacts(g, "1").unblocks).toEqual([]);
    expect(cardFacts(g, "2").unblocks).toEqual(["3"]);
  });

  it("neither counts nor passes through a dropped thread, which itself unblocks nothing", () => {
    const g = state(
      [
        graphNode("1"),
        graphNode("2", { lifecycle: "dropped", status: { kind: "dropped" } }),
        graphNode("3", { lifecycle: "draft" }),
        graphNode("4"),
      ],
      deps([
        ["1", "2"],
        ["2", "3"],
        ["1", "4"],
      ]),
    );
    expect(cardFacts(g, "1").unblocks).toEqual(["4"]);
    expect(cardFacts(g, "2").unblocks).toEqual([]);
  });

  it("names only direct dependents, ordered by tree number, then title", () => {
    // Stormline: 11 waits on 02; 12b on 11; 13, 14 and 15b on 12b; 15a on 14; 16 on 13-15b.
    const ids = ["02", "11", "12b", "13", "14", "15a", "15b", "16"];
    const g = state(
      ids.map((id, index) => graphNode(id, { title: `${id} ticket`, number: 20 - index })),
      deps([
        ["02", "11"],
        ["11", "12b"],
        ["11", "15b"],
        ["12b", "13"],
        ["12b", "14"],
        ["12b", "15b"],
        ["14", "15a"],
        ["13", "16"],
        ["14", "16"],
        ["15a", "16"],
        ["15b", "16"],
      ]),
    );
    expect(cardFacts(g, "02").unblocks).toEqual(["11"]);
    expect(cardFacts(g, "11").unblocks).toEqual(["15b", "12b"]);
    expect(cardFacts(g, "12b").unblocks).toEqual(["15b", "14", "13"]);
    expect(cardFacts(g, "13").unblocks).toEqual(["16"]);
  });
});
