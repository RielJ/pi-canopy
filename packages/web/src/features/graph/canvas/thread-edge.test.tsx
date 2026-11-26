import type { GraphNode } from "@pi-canopy/shared/api/views";
import { act, render } from "@testing-library/react";
import { Position } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { createGraphSync } from "@/features/sync/graph-store";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";
import { createGraphViewStore, GraphContext, type GraphContextValue } from "./graph-context";
import { ThreadEdge } from "./thread-edge";

/** Renders the edge head → child, with `child` built from `overrides`. */
function renderEdge(overrides: { head?: Partial<GraphNode>; child?: Partial<GraphNode> } = {}) {
  const graph = createGraphSync("r1");
  graph.applyPatch(
    graphPatch({
      reset: true,
      upsertNodes: [
        graphNode("head", { mode: "discuss", ...overrides.head }),
        graphNode("c", { parentId: "head", kind: "fork", mode: "build", ...overrides.child }),
        graphNode("other", { parentId: "head", kind: "fork" }),
      ],
      upsertEdges: [graphEdge("parent", "head", "c"), graphEdge("parent", "head", "other")],
    }),
  );
  const view = createGraphViewStore();
  const context: GraphContextValue = {
    graph,
    view,
    highlight() {},
    open() {},
    href: () => undefined,
    move() {},
  };
  const { container } = render(
    <GraphContext value={context}>
      <svg>
        <ThreadEdge
          id="e"
          source="head"
          target="c"
          sourceX={130}
          sourceY={96}
          targetX={430}
          targetY={168}
          sourcePosition={Position.Bottom}
          targetPosition={Position.Top}
          animated={false}
          selected={false}
          deletable={false}
          selectable={false}
        />
      </svg>
    </GraphContext>,
  );
  const edge = () => container.querySelector<SVGPathElement>("path.thread-edge");
  return { container, edge, view };
}

describe("ThreadEdge", () => {
  it("curves from the parent's bottom centre to the child's top centre, solid under a Build child (FR-G3)", () => {
    const { container, edge } = renderEdge();
    // One cubic bezier: it leaves the parent heading down and reaches the child heading down.
    expect(edge()?.getAttribute("d")).toMatch(/^M130,96 C130,\d+(\.\d+)? 430,\d+(\.\d+)? 430,168$/);
    expect(edge()).not.toHaveClass("thread-edge-subhead");
    expect(container.querySelector(".thread-edge-arrow")).toBeNull();
  });

  it("is dashed with an arrowhead at the parent for a Discuss sub-head (FR-G8)", () => {
    const { container, edge } = renderEdge({ child: { mode: "discuss" } });
    expect(edge()).toHaveClass("thread-edge-subhead");
    // The arrow's tip is the edge's start: the parent's bottom centre.
    expect(container.querySelector(".thread-edge-arrow")?.getAttribute("d")).toMatch(/^M 130 96 /);
  });

  it.each([
    [{ kind: "needs_you", cause: "ask_user" } as const, "attention"],
    [{ kind: "building" } as const, "building"],
    [{ kind: "discussing" } as const, "running"],
    [{ kind: "done" } as const, "neutral"],
    [{ kind: "ready" } as const, "neutral"],
  ])("takes its colour from the child's status %j (FR-G9)", (status, tone) => {
    const { edge } = renderEdge({ child: { status } });
    expect(edge()).toHaveAttribute("data-tone", tone);
  });

  it("runs a dash from parent to child while the child builds", () => {
    const { edge } = renderEdge({ child: { status: { kind: "building" } } });
    expect(edge()).toHaveClass("thread-edge-building");
    const { edge: idle } = renderEdge({ child: { status: { kind: "ready" } } });
    expect(idle()).not.toHaveClass("thread-edge-building");
  });

  it("brightens, thickens and adds a flow for a lit lineage; a hover elsewhere dims nothing (FR-G7)", () => {
    const { container, edge, view } = renderEdge();
    act(() => view.setState({ lineage: new Set(["head", "c"]) }));
    expect(edge()).toHaveClass("thread-edge-lit");
    expect(edge()?.style.strokeWidth).toBe("2.5");
    expect(container.querySelector(".thread-edge-flow")).not.toBeNull();

    act(() => view.setState({ lineage: new Set(["head", "other"]) }));
    expect(edge()).not.toHaveClass("thread-edge-lit");
    expect(edge()).not.toHaveClass("thread-edge-dim");
    expect(container.querySelector(".thread-edge-flow")).toBeNull();
  });
});
