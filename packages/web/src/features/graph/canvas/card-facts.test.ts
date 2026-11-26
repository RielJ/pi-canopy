/** `cardFacts`: what a card waits on and how many children need you (thread-structure FR-G4, FR-G5). */
import { describe, expect, it } from "vitest";
import type { GraphState } from "@/features/sync/graph-store";
import { graphEdge, graphNode } from "@/mocks/graph-mock";
import { cardFacts } from "./card-facts";

function state(
  nodes: ReturnType<typeof graphNode>[],
  edges: ReturnType<typeof graphEdge>[],
): GraphState {
  return {
    nodes: new Map(nodes.map((node) => [node.id, node])),
    edges: new Map(edges.map((edge) => [edge.id, edge])),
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
    expect(cardFacts(graph, "w").waitingOn).toEqual(["Parser"]);
  });

  it("counts settled and total dependencies for Waiting n/m", () => {
    expect(cardFacts(graph, "w")).toMatchObject({ waitSettled: 1, waitTotal: 2 });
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
        graphEdge("dependency", "y", "w"),
        graphEdge("dependency", "missing", "w"),
      ],
    );
    expect(cardFacts(g, "w")).toEqual({
      waitingOn: ["Open"],
      waitSettled: 1,
      waitTotal: 2,
      needsYou: 0,
    });
  });

  it("counts the children that need you", () => {
    expect(cardFacts(graph, "h").needsYou).toBe(2);
    expect(cardFacts(graph, "a").needsYou).toBe(0);
  });

  it("returns one shared empty value for a card with nothing to show", () => {
    expect(cardFacts(graph, "b")).toBe(cardFacts(graph, "c"));
    expect(cardFacts(graph, "b")).toEqual({
      waitingOn: [],
      waitSettled: 0,
      waitTotal: 0,
      needsYou: 0,
    });
  });

  it("returns the same object for the same state, so a selector stays stable", () => {
    expect(cardFacts(graph, "w")).toBe(cardFacts(graph, "w"));
  });
});
