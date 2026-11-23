import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ELK from "elkjs/lib/elk.bundled.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createGraphSync } from "@/features/sync";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";
import { GraphCanvas } from "./graph-view";

// Reduced motion on: jsdom can't run d3-zoom's animated pan (it yields NaN transforms).
// jsdom has no layout. React Flow sizes its pane from offsetWidth/offsetHeight and watches it with
// ResizeObserver; give it a 1200×800 viewport so cards count as visible.
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
const sizes = { offsetWidth: 1200, offsetHeight: 800 };
const saved = Object.keys(sizes).map((key) => ({
  key,
  descriptor: Object.getOwnPropertyDescriptor(HTMLElement.prototype, key),
}));
beforeAll(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduce"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  for (const [key, value] of Object.entries(sizes)) {
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => value });
  }
});
afterAll(() => {
  vi.unstubAllGlobals();
  for (const { key, descriptor } of saved) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, key, descriptor);
  }
});

// The bundled ELK runs on this thread; the app runs the same code in a Web Worker.
vi.mock("./layout-engine", () => {
  const elk = new ELK();
  return { layoutEngine: () => elk };
});

function setup() {
  const graph = createGraphSync("r1");
  //       head
  //     a      b      (b depends on a)
  //     c
  graph.applyPatch(
    graphPatch({
      reset: true,
      upsertNodes: [
        graphNode("head", { title: "Root", status: { kind: "waiting", settled: 0, total: 2 } }),
        graphNode("a", {
          parentId: "head",
          kind: "fork",
          label: "THREAD",
          title: "Alpha",
          status: { kind: "building" },
          unblocks: 1,
        }),
        graphNode("b", {
          parentId: "head",
          kind: "fork",
          label: "DRAFT",
          title: "Beta",
          mode: "build",
          status: { kind: "waiting_on_sibling" },
        }),
        graphNode("c", {
          parentId: "a",
          kind: "fork",
          label: "THREAD",
          title: "Gamma",
          status: { kind: "done" },
        }),
      ],
      upsertEdges: [
        graphEdge("parent", "head", "a"),
        graphEdge("parent", "head", "b"),
        graphEdge("parent", "a", "c"),
        graphEdge("dependency", "a", "b"),
      ],
    }),
  );
  const onOpenThread = vi.fn<(node: { id: string; rootId: string }) => void>();
  const onThreadActions = vi.fn<(threadId: string) => void>();
  render(
    <div style={{ display: "flex", flexDirection: "column", width: 1200, height: 800 }}>
      <GraphCanvas graph={graph} onOpenThread={onOpenThread} onThreadActions={onThreadActions} />
    </div>,
  );
  return { graph, onOpenThread, onThreadActions };
}

const card = (name: RegExp) => screen.getByRole("button", { name });
/** A card's x in flow coordinates, read from React Flow's node transform. */
function xOf(name: RegExp): number {
  const node = card(name).closest<HTMLElement>(".react-flow__node");
  return Number(/translate\((-?[\d.]+)px/.exec(node?.style.transform ?? "")?.[1]);
}

describe("GraphCanvas", () => {
  it("renders each thread as a labelled button with its FR-14 content", async () => {
    setup();
    await waitFor(() => expect(card(/^Thread Alpha, Building/)).toBeInTheDocument());
    expect(card(/^Head Root, Waiting 0\/2/)).toBeInTheDocument();
    expect(card(/^Draft Beta/)).toHaveTextContent("TaskCard");
    expect(card(/^Thread Alpha/)).toHaveTextContent("unblocks 1");
    expect(card(/^Thread Gamma, Done/)).not.toHaveTextContent("unblocks");
  });

  it("dims everything outside the hovered thread's lineage", async () => {
    const user = userEvent.setup();
    setup();
    await waitFor(() => expect(card(/^Thread Gamma/)).toBeInTheDocument());
    await user.hover(card(/^Thread Gamma/));
    expect(card(/^Thread Gamma/)).toHaveAttribute("data-emphasis", "lit");
    expect(card(/^Thread Alpha/)).toHaveAttribute("data-emphasis", "lit");
    expect(card(/^Head Root/)).toHaveAttribute("data-emphasis", "lit");
    expect(card(/^Draft Beta/)).toHaveAttribute("data-emphasis", "dim");
    await user.unhover(card(/^Thread Gamma/));
    expect(card(/^Draft Beta/)).toHaveAttribute("data-emphasis", "normal");
  });

  it("opens a chat on click and asks for thread actions on right-click", async () => {
    // fireEvent, not user-event: user-event's mousedown has no `view`, which d3-zoom's pan needs.
    const { onOpenThread, onThreadActions } = setup();
    await waitFor(() => expect(card(/^Thread Alpha/)).toBeInTheDocument());
    fireEvent.click(card(/^Thread Alpha/));
    expect(onOpenThread).toHaveBeenCalledWith(expect.objectContaining({ id: "a", rootId: "r1" }));
    expect(fireEvent.contextMenu(card(/^Draft Beta/))).toBe(false); // default menu prevented
    expect(onThreadActions).toHaveBeenCalledWith("b");
  });

  it("moves focus with the arrow keys and opens with Enter, one tab stop at a time", async () => {
    const user = userEvent.setup();
    const { onOpenThread } = setup();
    await waitFor(() => expect(card(/^Head Root/)).toHaveAttribute("tabindex", "0"));
    expect(card(/^Thread Alpha/)).toHaveAttribute("tabindex", "-1");
    await user.tab();
    expect(card(/^Head Root/)).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toMatch(
        /^(Thread Alpha|Draft Beta)/,
      ),
    );
    // Alpha and Beta share a row in either order; step sideways to Alpha if needed.
    expect(xOf(/^Thread Alpha/)).not.toBe(xOf(/^Draft Beta/)); // both parsed, side by side
    if (card(/^Draft Beta/) === document.activeElement) {
      await user.keyboard(
        xOf(/^Thread Alpha/) < xOf(/^Draft Beta/) ? "{ArrowLeft}" : "{ArrowRight}",
      );
    }
    await waitFor(() => expect(card(/^Thread Alpha/)).toHaveFocus());
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(card(/^Thread Gamma/)).toHaveFocus());
    expect(card(/^Thread Gamma/)).toHaveAttribute("tabindex", "0");
    await user.keyboard("{Enter}");
    expect(onOpenThread).toHaveBeenCalledWith(expect.objectContaining({ id: "c" }));
  });

  it("lays out again on a topology change but not on a status change", async () => {
    const { layoutEngine } = await import("./layout-engine");
    const spy = vi.spyOn(layoutEngine(), "layout");
    const { graph } = setup();
    await waitFor(() => expect(card(/^Thread Alpha, Building/)).toBeInTheDocument());
    const calls = spy.mock.calls.length;
    act(() =>
      graph.applyPatch(
        graphPatch({
          upsertNodes: [
            graphNode("a", {
              parentId: "head",
              kind: "fork",
              label: "THREAD",
              title: "Alpha",
              status: { kind: "done" },
            }),
          ],
        }),
      ),
    );
    await waitFor(() => expect(card(/^Thread Alpha, Done/)).toBeInTheDocument());
    expect(spy.mock.calls.length).toBe(calls);
    act(() =>
      graph.applyPatch(
        graphPatch({
          upsertNodes: [graphNode("d", { parentId: "c", title: "Delta" })],
          upsertEdges: [graphEdge("parent", "c", "d")],
        }),
      ),
    );
    await waitFor(() => expect(card(/Delta/)).toBeInTheDocument());
    expect(spy.mock.calls.length).toBeGreaterThan(calls);
    spy.mockRestore();
  });
});
