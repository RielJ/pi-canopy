import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createGraphSync } from "@/features/sync/graph-store";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";
import type { ThreadFilter } from "../filter/filter";
import { ThreadList } from "./thread-list";

function seededGraph() {
  const graph = createGraphSync("r1");
  //       head
  //     a      b      (b depends on a)
  //     c
  graph.applyPatch(
    graphPatch({
      reset: true,
      upsertNodes: [
        graphNode("head", { title: "Plan the canvas", lastActivityAt: 3 }),
        graphNode("a", {
          parentId: "head",
          kind: "fork",
          title: "Alpha",
          label: "THREAD",
          unblocks: 1,
        }),
        graphNode("b", {
          parentId: "head",
          kind: "fork",
          title: "Bravo",
          label: "THREAD",
          status: { kind: "waiting", settled: 0, total: 1 },
        }),
        graphNode("c", {
          parentId: "a",
          kind: "side_quest",
          title: "Charlie",
          label: "THREAD",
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
  return graph;
}

/** Rows link into chats, so the list renders inside a router; the chat route records the visit. */
async function renderList(filter: ThreadFilter = {}, onClearFilter?: () => void) {
  const graph = seededGraph();
  const opened = vi.fn<(threadId: string) => void>();
  const root = createRootRoute();
  const listRoute = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <ThreadList graph={graph} filter={filter} onClearFilter={onClearFilter} />,
  });
  const chatRoute = createRoute({
    getParentRoute: () => root,
    path: "/r/$rootId/t/$threadId",
    component: function Chat() {
      const { threadId } = chatRoute.useParams();
      opened(threadId);
      return <p>chat {threadId}</p>;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([listRoute, chatRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByRole("list", { name: "Threads" });
  return { opened };
}

function rowNames() {
  return within(screen.getByRole("list", { name: "Threads" }))
    .getAllByRole("link")
    .map((link) => link.getAttribute("aria-label")?.split(",")[0]);
}

describe("ThreadList", () => {
  it("lists every thread as a link, in tree order", async () => {
    await renderList();
    expect(rowNames()).toEqual([
      "Head Plan the canvas",
      "Thread Alpha",
      "Thread Charlie",
      "Thread Bravo",
    ]);
  });

  it("names the dependency, the status and what a thread unblocks", async () => {
    await renderList();
    const bravo = screen.getByRole("link", { name: /^Thread Bravo/ });
    expect(bravo).toHaveAccessibleName(expect.stringContaining("waits on Alpha"));
    expect(bravo).toHaveTextContent("Waits on: Alpha");
    const alpha = screen.getByRole("link", { name: /^Thread Alpha/ });
    expect(alpha).toHaveAccessibleName(expect.stringContaining("unblocks 1"));
  });

  it("moves between rows with the arrow keys, Home and End, and opens a chat with Enter", async () => {
    const user = userEvent.setup();
    const { opened } = await renderList();
    const links = within(screen.getByRole("list", { name: "Threads" })).getAllByRole("link");
    // One tab stop: the first row.
    expect(links.map((link) => link.tabIndex)).toEqual([0, -1, -1, -1]);
    await user.tab();
    expect(links[0]).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(links[2]).toHaveFocus();
    await user.keyboard("{End}");
    expect(links[3]).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(links[3]).toHaveFocus();
    await user.keyboard("{Home}{ArrowUp}");
    expect(links[0]).toHaveFocus();
    await user.keyboard("{ArrowDown}{Enter}");
    await screen.findByText("chat a");
    expect(opened).toHaveBeenCalledWith("a");
  });

  it("leaves out non-matches but keeps muted ancestors that place a match", async () => {
    await renderList({ q: "charlie" });
    expect(rowNames()).toEqual(["Head Plan the canvas", "Thread Alpha", "Thread Charlie"]);
    expect(screen.getByRole("link", { name: /^Thread Alpha/ })).toHaveAccessibleName(
      expect.stringContaining("doesn't match the filter"),
    );
    expect(screen.getByRole("link", { name: /^Thread Charlie/ })).not.toHaveAccessibleName(
      expect.stringContaining("doesn't match"),
    );
  });

  it("says No threads match, with a Clear button, when nothing matches", async () => {
    const onClear = vi.fn<() => void>();
    const root = createRootRoute({
      component: () => (
        <ThreadList graph={seededGraph()} filter={{ q: "zzz" }} onClearFilter={onClear} />
      ),
    });
    const router = createRouter({
      routeTree: root,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    await screen.findByText("No threads match");
    await userEvent.setup().click(screen.getByRole("button", { name: "Clear filter" }));
    expect(onClear).toHaveBeenCalledOnce();
  });
});
