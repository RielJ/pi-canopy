import { drawnAfter, type LinkedNode } from "@pi-canopy/shared/places/drawn-after";
import { expect, it } from "vitest";
import { graphEdge, graphNode } from "@/mocks/graph-mock";
import { treeEdges } from "../tree";

// Core stores the place that `drawnAfter` gives, so a stored place must be the drawn one.
it("gives each node the place that the graph draws, on 300 random trees", () => {
  let state = 7;
  const random = (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
  let afterSibling = 0;

  for (let round = 0; round < 300; round += 1) {
    const nodes: LinkedNode[] = [{ id: "n0", parentId: null, number: 1, links: [] }];
    const size = 5 + random(25);
    for (let index = 1; index < size; index += 1) {
      const any = () => `n${random(index)}`;
      const links = [...new Set(Array.from({ length: random(4) }, any))];
      // Few leads, so many links are between siblings.
      nodes.push({
        id: `n${index}`,
        parentId: `n${random(Math.min(index, 3))}`,
        number: index + 1,
        links,
      });
    }
    const shuffled = nodes.toSorted((a, b) => ((a.number * 7) % 31) - ((b.number * 7) % 31));
    const drawn = treeEdges({
      nodes: shuffled.map(({ id, parentId, number }) => graphNode(id, { parentId, number })),
      edges: shuffled.flatMap(({ id, parentId, links }) => [
        ...(parentId === null ? [] : [graphEdge("parent", parentId, id)]),
        ...links.map((link, index) =>
          graphEdge(index % 2 === 0 ? "dependency" : "builds_on", link, id),
        ),
      ]),
    });

    const after = drawnAfter(shuffled);
    const under = nodes.flatMap(({ id, parentId }) =>
      parentId === null ? [] : [[id, after.get(id) ?? parentId]],
    );
    expect(Object.fromEntries(drawn.map((edge) => [edge.target, edge.source]))).toEqual(
      Object.fromEntries(under),
    );
    afterSibling += [...after.values()].filter((id) => id !== null).length;
  }
  expect(afterSibling).toBeGreaterThan(500);
});
