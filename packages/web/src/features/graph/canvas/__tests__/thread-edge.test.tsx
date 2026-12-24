import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { act, render } from "@testing-library/react";
import { Position } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import { createGraphSync } from "@/features/sync/graph-store";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";
import { createGraphViewStore, GraphContext, type GraphContextValue } from "../graph-context";
import { busPath, ThreadEdge } from "../thread-edge";

/** Renders the edge head → child, with `child` built from `overrides`. */
function renderEdge(overrides: { head?: Partial<TreeNode>; child?: Partial<TreeNode> } = {}) {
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
          sourceX={263}
          sourceY={48}
          targetX={305}
          targetY={164}
          sourcePosition={Position.Right}
          targetPosition={Position.Left}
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
  it("runs right from the parent, along the bar halfway between columns, then right to the child (FR-G3)", () => {
    const { edge } = renderEdge();
    // The parent's right border (260) to the child's left border (308), each 3 inside its handle;
    // the bar is at x 284.
    expect(edge()?.getAttribute("d")).toBe(
      "M260,48 H274 Q284,48 284,58 V154 Q284,164 294,164 H308",
    );
  });

  it("is the same line for every child state; only the tint at its end changes (FR-G9)", () => {
    const strokes = (["building", "needs_you", "done", "ready"] as const).map((kind) => {
      const status =
        kind === "needs_you" ? ({ kind, cause: "ask_user" } as const) : ({ kind } as const);
      const { edge } = renderEdge({ child: { status } });
      return [edge()?.getAttribute("class"), edge()?.getAttribute("d"), edge()?.style.strokeWidth];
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
    [{ kind: "dropped" } as const, "dropped"],
  ])("tints the end of the line for the child's status %j", (status, tone) => {
    const { container, edge } = renderEdge({ child: { status } });
    expect(container.querySelector(".thread-edge-tint")).toHaveAttribute("data-tone", tone);
    // The stroke is a gradient over the line's last 24 units, ending on the card's border.
    const gradient = container.querySelector("linearGradient");
    expect(edge()?.style.stroke).toContain(`#${gradient?.id}`);
    expect([gradient?.getAttribute("x1"), gradient?.getAttribute("x2")]).toEqual(["284", "308"]);
    expect(container.querySelector(".thread-edge-dot, .thread-edge-ring")).toBeNull();
  });

  it("gives every edge its own gradient id, safe inside url(#…)", () => {
    const { container } = renderEdge();
    expect(container.querySelector("linearGradient")?.id).toBe("thread-edge-tint-e");
  });

  it("draws a faint line for a dropped child", () => {
    const { edge } = renderEdge({ child: { status: { kind: "dropped" } } });
    expect(edge()).toHaveClass("thread-edge-dropped");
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
  it("runs straight to a child level with its parent", () => {
    expect(busPath({ x: 0, y: 100 }, { x: 80, y: 100 }, 40)).toBe("M0,100 H80");
  });

  it("turns up for a child above, with corners no wider than half the offset", () => {
    expect(busPath({ x: 0, y: 100 }, { x: 80, y: 94 }, 40)).toBe(
      "M0,100 H37 Q40,100 40,97 V97 Q40,94 43,94 H80",
    );
  });

  it("puts every sibling on the same trunk and bar", () => {
    const parent = { x: 260, y: 300 };
    const [above, below] = [100, 500].map((y) => busPath(parent, { x: 308, y }, 284));
    expect(above?.startsWith("M260,300 H274 Q284,300 ")).toBe(true);
    expect(below?.startsWith("M260,300 H274 Q284,300 ")).toBe(true);
  });
});
