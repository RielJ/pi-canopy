import type { GraphNode } from "@pi-canopy/shared/api/views";
import { act, render } from "@testing-library/react";
import { Position } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { createGraphSync } from "@/features/sync/graph-store";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";
import { createGraphViewStore, GraphContext, type GraphContextValue } from "./graph-context";
import { busPath, ThreadEdge } from "./thread-edge";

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
  it("runs down from the parent, along the bar halfway between rows, then down to the child (FR-G3)", () => {
    const { edge } = renderEdge();
    // Parent bottom centre (130,96), bar at y 132; the card's border is 3 below the handle (171),
    // and the line stops on top of the 4.5 cap that sits on it.
    expect(edge()?.getAttribute("d")).toBe(
      "M130,96 V122 Q130,132 140,132 H420 Q430,132 430,142 V166.5",
    );
  });

  it("is the same grey line for every child state; only the dot changes (FR-G9)", () => {
    const strokes = (["building", "needs_you", "done", "ready"] as const).map((kind) => {
      const status =
        kind === "needs_you" ? ({ kind, cause: "ask_user" } as const) : ({ kind } as const);
      const { edge } = renderEdge({ child: { status } });
      return [edge()?.getAttribute("class"), edge()?.style.stroke, edge()?.style.strokeWidth];
    });
    expect(new Set(strokes.map((s) => JSON.stringify(s))).size).toBe(1);
  });

  it.each([
    [{ kind: "needs_you", cause: "ask_user" } as const, "attention"],
    [{ kind: "building" } as const, "building"],
    [{ kind: "discussing" } as const, "running"],
    [{ kind: "failed", reason: "x" } as const, "failed"],
    [{ kind: "done" } as const, "done"],
    [{ kind: "ready" } as const, "pending"],
    [{ kind: "waiting_on_sibling", on: [] } as const, "pending"],
  ])(
    "caps the line with a half circle for the child's status %j, joined to the card",
    (status, tone) => {
      const { container } = renderEdge({ child: { status } });
      const cap = container.querySelector<SVGPathElement>("path.thread-edge-dot");
      expect(cap).toHaveAttribute("data-tone", tone);
      // A half circle whose flat side sits on the card's top border, with no gap to the line.
      expect(cap).toHaveAttribute("d", "M425.5,171 A4.5,4.5 0 0 1 434.5,171");
    },
  );

  it("pulses the dot while the child works and rings it when the child needs you", () => {
    const building = renderEdge({ child: { status: { kind: "building" } } }).container;
    expect(building.querySelector(".thread-edge-dot")).toHaveClass("thread-edge-pulse");
    const asks = renderEdge({
      child: { status: { kind: "needs_you", cause: "ask_user" } },
    }).container;
    expect(asks.querySelector(".thread-edge-ring")).not.toBeNull();
    expect(asks.querySelector(".thread-edge-dot")).not.toHaveClass("thread-edge-pulse");
  });

  it("draws a faint line and no dot for a dropped child", () => {
    const { container, edge } = renderEdge({ child: { status: { kind: "dropped" } } });
    expect(edge()).toHaveClass("thread-edge-dropped");
    expect(container.querySelector(".thread-edge-dot")).toBeNull();
  });

  it("brightens and adds a flow for a lit lineage without thickening it; a hover elsewhere dims nothing (FR-G7)", () => {
    const { container, edge, view } = renderEdge();
    const width = edge()?.style.strokeWidth;
    act(() => view.setState({ lineage: new Set(["head", "c"]) }));
    expect(edge()).toHaveClass("thread-edge-lit");
    expect(edge()?.style.strokeWidth).toBe(width);
    expect(container.querySelector(".thread-edge-flow")).not.toBeNull();

    act(() => view.setState({ lineage: new Set(["head", "other"]) }));
    expect(edge()).not.toHaveClass("thread-edge-lit");
    expect(edge()).not.toHaveClass("thread-edge-dim");
    expect(container.querySelector(".thread-edge-flow")).toBeNull();
  });
});

describe("busPath", () => {
  it("drops straight down to a child right under its parent", () => {
    expect(busPath({ x: 100, y: 0 }, { x: 100, y: 80 }, 40)).toBe("M100,0 V80");
  });

  it("turns left for a child to the left, with corners no wider than half the offset", () => {
    expect(busPath({ x: 100, y: 0 }, { x: 94, y: 80 }, 40)).toBe(
      "M100,0 V37 Q100,40 97,40 H97 Q94,40 94,43 V80",
    );
  });

  it("puts every sibling on the same trunk and bar", () => {
    const parent = { x: 300, y: 96 };
    const [left, right] = [100, 500].map((x) => busPath(parent, { x, y: 161 }, 132));
    expect(left?.startsWith("M300,96 V122 Q300,132 ")).toBe(true);
    expect(right?.startsWith("M300,96 V122 Q300,132 ")).toBe(true);
  });
});
