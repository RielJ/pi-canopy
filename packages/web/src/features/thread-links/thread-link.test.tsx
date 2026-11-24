import { Markdown } from "@/features/chat/content/markdown";
import type { GraphState } from "@/features/sync/graph-store";
import { graphNode } from "@/mocks/graph-mock";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { parseThreadLinkTarget, resolveThreadLink } from "./thread-link-target";

const NODES = new Map([
  ["h1", graphNode("h1", { title: "Auth rewrite", shortId: "84a3" })],
  ["t2", graphNode("t2", { title: "Token refresh", shortId: "c0de", parentId: "h1" })],
]);

const graph = vi.hoisted(() => ({ loaded: true }));

vi.mock("@/features/sync/sync-provider", () => ({
  useGraphSubscription: () => ({}),
  useGraphState: <T,>(_graph: unknown, select: (state: GraphState) => T): T =>
    select({
      nodes: NODES,
      edges: new Map(),
      topology: 0,
      loaded: graph.loaded,
      error: undefined,
      nextRows: [],
    }),
}));

async function renderMarkdown(text: string) {
  const history = createMemoryHistory({ initialEntries: ["/"] });
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Markdown text={text} /> }),
    history,
  });
  render(<RouterProvider router={router} />);
  await waitFor(() => expect(router.state.status).toBe("idle"));
  return history;
}

describe("parseThreadLinkTarget", () => {
  it("reads a thread route and a short-id link", () => {
    expect(parseThreadLinkTarget("/r/r1/t/t2")).toEqual({
      kind: "route",
      rootId: "r1",
      threadId: "t2",
    });
    expect(parseThreadLinkTarget("thread:84a3")).toEqual({ kind: "short-id", shortId: "84a3" });
  });

  it.each(["https://example.com/r/r1/t/t2", "/r/r1", "/r/r1/t/t2/files", "src/app.ts"])(
    "ignores %s",
    (href) => {
      expect(parseThreadLinkTarget(href)).toBeNull();
    },
  );

  it("misses a route whose root does not hold the thread", () => {
    expect(resolveThreadLink({ kind: "route", rootId: "r9", threadId: "t2" }, NODES)).toBeNull();
  });
});

describe("Markdown thread links (W12.5)", () => {
  it("opens a thread route link in the app, with the title as tooltip", async () => {
    const history = await renderMarkdown("See [the refresh branch](/r/r1/t/t2).");
    const link = await screen.findByRole("link", { name: "the refresh branch" });
    expect(link).toHaveAttribute("href", "/r/r1/t/t2");
    expect(link).toHaveAttribute("data-thread-link", "found");
    // A chat icon marks it as in-app, apart from external links; screen readers skip it.
    expect(link.querySelector("svg[data-thread-link-icon]")).toHaveAttribute("aria-hidden");
    await userEvent.hover(link);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Token refresh");
    await userEvent.click(link);
    expect(history.location.pathname).toBe("/r/r1/t/t2");
  });

  it("opens a short-id link in the app", async () => {
    await renderMarkdown("Waits on [auth](thread:84a3).");
    const link = await screen.findByRole("link", { name: "auth" });
    expect(link).toHaveAttribute("href", "/r/r1/t/h1");
    await userEvent.hover(link);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Auth rewrite");
  });

  it("renders an unknown target as text whose reason a click or tap shows", async () => {
    await renderMarkdown("Gone: [old branch](thread:dead) and [route](/r/r1/t/nope).");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    // jsdom trims the space before the screen-reader suffix; browsers keep it.
    const missing = screen.getByRole("button", { name: /^old branch ?\(thread not found\)$/ });
    expect(missing).toHaveAttribute("data-thread-link", "not-found");
    expect(screen.getByRole("button", { name: /^route ?\(thread not found\)$/ })).toBeVisible();
    // A tap fires click, not hover, so the reason must open on click.
    await userEvent.click(missing);
    const reason = await screen.findByRole("dialog");
    expect(reason).toHaveTextContent("Thread not found");
    expect(reason).toHaveTextContent("deleted, or it lives in another root");
  });

  it("keeps an external link as streamdown's confirm-first link", async () => {
    await renderMarkdown("Read [the docs](https://example.com/docs).");
    expect(await screen.findByRole("button", { name: "the docs" })).toBeVisible();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
