import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ELK from "elkjs/lib/elk.bundled.js";
import { setupServer, type SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SyncProvider } from "@/features/sync/sync-provider";
import { createMockApi } from "@/mocks/handlers";
import { createGraphSync } from "@/features/sync/graph-store";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";
import { TREE_CLOSE_IDS, treeCloseData } from "@/mocks/tree-close-fixtures";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import type { TreeSummary } from "@pi-canopy/shared/tree/tree";
import { treeSummaryOf } from "@/mocks/tree-summary";
import type { ThreadFilter } from "../filter/filter";
import { TreeRootsContext } from "../canvas/node-menu";
import { GraphCanvas } from "../graph-view";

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
vi.mock("../layout/layout-engine", () => {
  const elk = new ELK();
  return { layoutEngine: () => elk };
});

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

/**
 * `api`: the mock API and sync socket, which the card menu's items need (Complete, Archive).
 * `roots`: what the graph page gives the card menu for Close and Reopen; none by default.
 */
function setup(
  filter: ThreadFilter = {},
  focus?: string,
  { api = false, roots }: { api?: boolean; roots?: readonly TreeSummary[] } = {},
) {
  const graph = createGraphSync("r1");
  //       head
  //     a      b      (b depends on a)
  //     c
  graph.applyPatch(
    graphPatch({
      reset: true,
      upsertNodes: [
        graphNode("head", {
          title: "Root",
          status: { kind: "waiting", settled: 0, total: 2 },
          number: 1,
          waitingOn: ["a", "b"],
        }),
        graphNode("a", {
          parentId: "head",
          kind: "fork",
          label: "THREAD",
          title: "Alpha",
          status: { kind: "building" },
          unblocks: 1,
          number: 2,
        }),
        graphNode("b", {
          parentId: "head",
          kind: "fork",
          label: "DRAFT",
          title: "Beta",
          mode: "build",
          status: { kind: "waiting_on_sibling" },
          number: 3,
          waitingOn: ["a"],
        }),
        graphNode("c", {
          parentId: "a",
          kind: "fork",
          label: "THREAD",
          title: "Gamma",
          status: { kind: "done" },
          number: 4,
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

  const onClearFilter = vi.fn<() => void>();
  const onClearFocus = vi.fn<() => void>();
  const ui = (current: ThreadFilter, currentFocus: string | undefined) => (
    <div style={{ display: "flex", flexDirection: "column", width: 1200, height: 800 }}>
      <GraphCanvas
        graph={graph}
        filter={current}
        onClearFilter={onClearFilter}
        focus={currentFocus}
        onClearFocus={onClearFocus}
        onOpenThread={onOpenThread}
        threadHref={(node) => `/p/p1/r/${node.rootId}/t/${node.id}`}
      />
    </div>
  );
  const queryClient = new QueryClient();
  if (api) {
    server = setupServer(...createMockApi({ signedIn: true }).handlers);
    server.listen({ onUnhandledFrame: "error" });
  }
  const { rerender } = render(ui(filter, focus), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <TreeRootsContext value={roots}>
          {api ? <SyncProvider>{children}</SyncProvider> : children}
        </TreeRootsContext>
      </QueryClientProvider>
    ),
  });
  return {
    graph,
    onOpenThread,
    onClearFilter,
    onClearFocus,
    setFilter: (next: ThreadFilter) => rerender(ui(next, focus)),
    setFocus: (next: string | undefined) => rerender(ui(filter, next)),
  };
}

const card = (name: RegExp) => screen.getByRole("button", { name });
/** A card's x in flow coordinates, read from React Flow's node transform. */
function xOf(name: RegExp): number {
  const node = card(name).closest<HTMLElement>(".react-flow__node");
  return Number(/translate\((-?[\d.]+)px/.exec(node?.style.transform ?? "")?.[1]);
}

function yOf(name: RegExp): number {
  const node = card(name).closest<HTMLElement>(".react-flow__node");
  return Number(/translate\(-?[\d.]+px, ?(-?[\d.]+)px/.exec(node?.style.transform ?? "")?.[1]);
}

describe("GraphCanvas", () => {
  it("renders each thread as a labelled button with its FR-14 content", async () => {
    setup();
    await waitFor(() => expect(card(/^Thread Alpha, Building/)).toBeInTheDocument());
    expect(card(/^Head Root, Waiting 0\/2/)).toBeInTheDocument();
    expect(card(/^Draft Beta/)).toHaveTextContent("TaskCard");
    expect(card(/^Thread Alpha/)).toHaveTextContent("unblocks #3");
    expect(card(/^Thread Alpha/)).toHaveTextContent("THREAD#2");
    expect(card(/^Draft Beta/)).toHaveAccessibleName(/, waiting on #2 Alpha, .*ID #3$/);
    expect(card(/^Thread Gamma, Done/)).not.toHaveTextContent("unblocks");
  });

  it("lights the hovered thread's lineage, scales the card, and dims no card", async () => {
    const user = userEvent.setup();
    setup();
    await waitFor(() => expect(card(/^Thread Gamma/)).toBeInTheDocument());
    await user.hover(card(/^Thread Gamma/));
    expect(card(/^Thread Gamma/)).toHaveAttribute("data-emphasis", "lit");
    expect(card(/^Thread Gamma/)).toHaveClass("hover:scale-[1.03]");
    expect(card(/^Thread Alpha/)).toHaveAttribute("data-emphasis", "lit");
    expect(card(/^Head Root/)).toHaveAttribute("data-emphasis", "lit");
    // Beta is a sibling branch, and only a dependent of Alpha: neither lineage nor dimmed.
    expect(card(/^Draft Beta/)).toHaveAttribute("data-emphasis", "normal");
    await user.unhover(card(/^Thread Gamma/));
    expect(card(/^Draft Beta/)).toHaveAttribute("data-emphasis", "normal");
  });

  it("puts no order numbers on the cards a hovered card unblocks", async () => {
    const user = userEvent.setup();
    setup();
    await waitFor(() => expect(card(/^Thread Alpha/)).toBeInTheDocument());
    await user.hover(card(/^Thread Alpha/));
    expect(card(/^Draft Beta/).querySelector("[data-unblocked-order]")).toBeNull();
  });

  it("marks the cards the hovered card waits on, and clears them on leave", async () => {
    const user = userEvent.setup();
    setup();
    await waitFor(() => expect(card(/^Head Root/)).toBeInTheDocument());
    const blocking = (name: RegExp) => card(name).querySelector("[data-blocking]");
    await user.hover(card(/^Head Root/));
    expect(blocking(/^Thread Alpha/)).toHaveTextContent("blocking");
    expect(blocking(/^Draft Beta/)).not.toBeNull();
    expect(blocking(/^Thread Gamma/)).toBeNull();
    await user.hover(card(/^Draft Beta/));
    expect(blocking(/^Thread Alpha/)).not.toBeNull();
    expect(blocking(/^Head Root/)).toBeNull();
    expect(blocking(/^Draft Beta/)).toBeNull();
    await user.unhover(card(/^Draft Beta/));
    expect(blocking(/^Thread Alpha/)).toBeNull();
  });

  it("rings the cards the hovered card depends on, done ones too", async () => {
    const user = userEvent.setup();
    const { graph } = setup();
    graph.applyPatch(
      graphPatch({
        upsertNodes: [
          graphNode("d", { parentId: "head", title: "Delta", status: { kind: "done" }, number: 5 }),
          graphNode("e", { parentId: "head", title: "Epsilon", number: 6, waitingOn: ["a"] }),
        ],
        upsertEdges: [
          graphEdge("parent", "head", "d"),
          graphEdge("parent", "head", "e"),
          graphEdge("dependency", "a", "e"),
          graphEdge("builds_on", "d", "e"),
        ],
      }),
    );
    await waitFor(() => expect(card(/Epsilon/)).toBeInTheDocument());
    const ringed = () =>
      [/^Head Root/, /Alpha, Building/, /^Draft Beta/, /Gamma/, /Delta/, /Epsilon/].filter((name) =>
        card(name).hasAttribute("data-depended-on"),
      );
    expect(ringed()).toEqual([]);
    await user.hover(card(/Epsilon/));
    expect(ringed()).toEqual([/Alpha, Building/, /Delta/]);
    await user.unhover(card(/Epsilon/));
    expect(ringed()).toEqual([]);
  });

  it("opens a chat on click", async () => {
    // fireEvent, not user-event: user-event's mousedown has no `view`, which d3-zoom's pan needs.
    const { onOpenThread } = setup();
    await waitFor(() => expect(card(/^Thread Alpha/)).toBeInTheDocument());
    fireEvent.click(card(/^Thread Alpha/));
    expect(onOpenThread).toHaveBeenCalledWith(expect.objectContaining({ id: "a", rootId: "r1" }));
  });

  it("opens the card's menu on right-click, with the branch actions on an open branch", async () => {
    const { onOpenThread } = setup({}, undefined, { api: true });
    await waitFor(() => expect(card(/^Draft Beta/)).toBeInTheDocument());
    expect(fireEvent.contextMenu(card(/^Draft Beta/))).toBe(false); // default menu prevented
    const menu = await screen.findByRole("menu");
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual(["Open chat", "Copy link", "Complete branch", "Drop branch…", "Archive"]);

    fireEvent.click(within(menu).getByRole("menuitem", { name: "Open chat" }));
    expect(onOpenThread).toHaveBeenCalledWith(expect.objectContaining({ id: "b", rootId: "r1" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("offers no branch actions on a HEAD or a settled branch", async () => {
    setup({}, undefined, { api: true });
    await waitFor(() => expect(card(/^Thread Gamma, Done/)).toBeInTheDocument());
    for (const name of [/^Head Root/, /^Thread Gamma, Done/]) {
      fireEvent.contextMenu(card(name));
      const menu = await screen.findByRole("menu");
      expect(within(menu).queryByRole("menuitem", { name: "Complete branch" })).toBeNull();
      expect(within(menu).getByRole("menuitem", { name: "Archive" })).toBeInTheDocument();
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  });

  describe("Close and Reopen on a root HEAD", () => {
    const fixtures = treeCloseData(0).roots.map(treeSummaryOf);
    /** The HEAD's root as the graph page's roots list it: a plain chat tree unless overridden. */
    function headRoot(overrides: Partial<TreeSummary> = {}): TreeSummary {
      const plain = fixtures.find((root) => root.id === TREE_CLOSE_IDS.plain);
      if (plain === undefined) throw new Error("no plain root fixture");
      return { ...plain, id: "head", title: "Root", ...overrides };
    }
    const feature = fixtures.find((root) => root.id === TREE_CLOSE_IDS.feature)?.feature;

    /** The setup graph's HEAD made a root HEAD (its id is its root's), with `fields` on top. */
    function setupRoot(roots: readonly TreeSummary[], fields: Partial<TreeNode> = {}) {
      const { graph } = setup({}, undefined, { api: true, roots });
      act(() =>
        graph.applyPatch(
          graphPatch({
            upsertNodes: [
              graphNode("head", {
                rootId: "head",
                title: "Root",
                status: { kind: "waiting", settled: 0, total: 2 },
                ...fields,
              }),
            ],
          }),
        ),
      );
    }

    async function menuItems(name: RegExp): Promise<(string | null)[]> {
      await waitFor(() => expect(card(name)).toBeInTheDocument());
      fireEvent.contextMenu(card(name));
      const menu = await screen.findByRole("menu");
      const items = within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent);
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      return items;
    }

    it("offers Close chat tree on a plain root's HEAD and not on its branches", async () => {
      setupRoot([headRoot()]);
      expect(await menuItems(/^Head Root/)).toEqual([
        "Open chat",
        "Copy link",
        "Archive",
        "Close chat tree…",
      ]);
      expect(await menuItems(/^Thread Gamma, Done/)).toEqual(["Open chat", "Copy link", "Archive"]);
    });

    it("offers Close feature on a feature root's HEAD", async () => {
      setupRoot([headRoot({ feature })]);
      expect(await menuItems(/^Head Root/)).toContain("Close feature…");
    });

    it("offers no Close on a root the roots do not list", async () => {
      setupRoot([]);
      expect(await menuItems(/^Head Root/)).toEqual(["Open chat", "Copy link", "Archive"]);
    });

    it("offers Reopen, not Archive or Close, on a closed root's HEAD", async () => {
      const closed = { rootId: "head", outcome: "done", reason: null, at: 0 } as const;
      setupRoot([headRoot({ tree: { archived: true }, closed })], {
        archived: true,
        archivedInTree: true,
        closed,
      });
      expect(await menuItems(/^Head Root/)).toEqual(["Open chat", "Copy link", "Reopen chat tree"]);
    });
  });

  it("moves focus with the arrow keys and opens with Enter, one tab stop at a time", async () => {
    const user = userEvent.setup();
    const { onOpenThread } = setup();
    await waitFor(() => expect(card(/^Head Root/)).toHaveAttribute("tabindex", "0"));
    expect(card(/^Thread Alpha/)).toHaveAttribute("tabindex", "-1");
    await user.tab();
    expect(card(/^Head Root/)).toHaveFocus();
    // Beta waits on Alpha, so the tree is Root → Alpha → (Gamma, Beta).
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(card(/^Thread Alpha/)).toHaveFocus());
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toMatch(
        /^(Thread Gamma|Draft Beta)/,
      ),
    );
    // Gamma and Beta share a row in either order; step sideways to Gamma if needed.
    expect(yOf(/^Thread Gamma/)).toBe(yOf(/^Draft Beta/));
    if (card(/^Draft Beta/) === document.activeElement) {
      await user.keyboard(
        xOf(/^Thread Gamma/) < xOf(/^Draft Beta/) ? "{ArrowLeft}" : "{ArrowRight}",
      );
    }
    await waitFor(() => expect(card(/^Thread Gamma/)).toHaveFocus());
    expect(card(/^Thread Gamma/)).toHaveAttribute("tabindex", "0");
    await user.keyboard("{Enter}");
    expect(onOpenThread).toHaveBeenCalledWith(expect.objectContaining({ id: "c" }));
  });

  it("lays out again on a topology change but not on a status change", async () => {
    const { layoutEngine } = await import("../layout/layout-engine");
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

  describe("focus", () => {
    it("dims everything outside the focused thread's lineage, and names it with a way out", async () => {
      const user = userEvent.setup();
      const { onClearFocus, setFocus } = setup({}, "c");
      await waitFor(() => expect(card(/^Draft Beta/)).toHaveAttribute("data-emphasis", "dim"));
      // Gamma's ancestors stay; its sibling branch dims.
      for (const name of [/^Head Root/, /^Thread Alpha/, /^Thread Gamma/]) {
        expect(card(name)).toHaveAttribute("data-emphasis", "normal");
      }
      // The focused thread itself is marked, not only its lineage.
      expect(card(/^Thread Gamma/)).toHaveAttribute("aria-current", "true");
      expect(card(/^Thread Alpha/)).not.toHaveAttribute("aria-current");
      expect(screen.getByText(/^Lineage of/).parentElement).toHaveTextContent("Lineage of Gamma");
      await user.click(screen.getByRole("button", { name: "Show the whole graph" }));
      expect(onClearFocus).toHaveBeenCalledOnce();

      setFocus(undefined);
      await waitFor(() => expect(card(/^Draft Beta/)).toHaveAttribute("data-emphasis", "normal"));
      expect(screen.queryByRole("button", { name: "Show the whole graph" })).toBeNull();
      expect(card(/^Thread Gamma/)).not.toHaveAttribute("aria-current");
    });

    it("ignores a focus id that isn't on the graph", async () => {
      setup({}, "gone");
      await waitFor(() => expect(card(/^Draft Beta/)).toBeInTheDocument());
      expect(card(/^Draft Beta/)).toHaveAttribute("data-emphasis", "normal");
      expect(document.querySelector("[aria-current]")).toBeNull();
      expect(screen.queryByRole("button", { name: "Show the whole graph" })).toBeNull();
    });
  });

  describe("thread filter", () => {
    // jsdom renders no edges (handles have no size); `edgeMatchesFilter` is covered in filter.test.
    it("dims the cards that don't match, without a new layout", async () => {
      const { layoutEngine } = await import("../layout/layout-engine");
      const spy = vi.spyOn(layoutEngine(), "layout");
      const { setFilter } = setup();
      await waitFor(() => expect(card(/^Thread Alpha/)).toBeInTheDocument());
      const calls = spy.mock.calls.length;
      setFilter({ q: "alpha" });
      await waitFor(() => expect(card(/^Draft Beta/)).toHaveAttribute("data-emphasis", "dim"));
      expect(card(/^Thread Alpha/)).toHaveAttribute("data-emphasis", "normal");
      expect(card(/^Head Root/)).toHaveAttribute("data-emphasis", "dim");
      setFilter({ status: ["running", "done"] });
      await waitFor(() => expect(card(/^Thread Gamma/)).toHaveAttribute("data-emphasis", "normal"));
      expect(card(/^Draft Beta/)).toHaveAttribute("data-emphasis", "dim");
      expect(spy.mock.calls.length).toBe(calls);
      spy.mockRestore();
    });

    it("removes settled threads under Hide settled, and lays out again", async () => {
      const { graph, setFilter } = setup();
      await waitFor(() => expect(card(/^Thread Gamma, Done/)).toBeInTheDocument());
      setFilter({ hideSettled: true });
      await waitFor(() => expect(screen.queryByRole("button", { name: /Gamma/ })).toBeNull());
      expect(card(/^Thread Alpha/)).toBeInTheDocument();
      // A thread that settles while the filter is on leaves the canvas too.
      act(() =>
        graph.applyPatch(
          graphPatch({
            upsertNodes: [
              graphNode("b", {
                parentId: "head",
                kind: "fork",
                label: "DRAFT",
                title: "Beta",
                status: { kind: "dropped" },
              }),
            ],
          }),
        ),
      );
      await waitFor(() => expect(screen.queryByRole("button", { name: /^Draft Beta/ })).toBeNull());
      setFilter({});
      await waitFor(() => expect(card(/^Thread Gamma/)).toBeInTheDocument());
    });

    it("keeps a settled head that a visible thread needs, dimmed", async () => {
      const { graph, setFilter } = setup({ hideSettled: true });
      act(() =>
        graph.applyPatch(
          graphPatch({
            upsertNodes: [graphNode("head", { title: "Root", status: { kind: "done" } })],
          }),
        ),
      );
      await waitFor(() => expect(card(/^Head Root, Done/)).toHaveAttribute("data-emphasis", "dim"));
      expect(card(/^Thread Alpha/)).toHaveAttribute("data-emphasis", "normal");
      setFilter({});
      await waitFor(() => expect(card(/^Head Root/)).toHaveAttribute("data-emphasis", "normal"));
    });

    it("says no threads match, with a way to clear the filter", async () => {
      const user = userEvent.setup();
      const { onClearFilter } = setup({ q: "nothing like this" });
      await user.click(await screen.findByRole("button", { name: "Clear filter" }));
      expect(screen.getByText("No threads match")).toBeInTheDocument();
      expect(onClearFilter).toHaveBeenCalledOnce();
    });
  });
});
