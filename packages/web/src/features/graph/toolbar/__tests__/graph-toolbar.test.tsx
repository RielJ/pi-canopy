import { createMockApi } from "@/mocks/handlers";
import type { TreeSummary } from "@pi-canopy/shared/contract/tree/tree";
import { treeSummaryOf } from "@/mocks/tree-summary";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphToolbar } from "../graph-toolbar";

// Radix Select uses pointer capture, which jsdom lacks.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
});

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function root(id: string, title: string, threadCount: number): TreeSummary {
  return treeSummaryOf({
    id,
    title,
    repo: { path: "/code/app", baseBranch: "main", baseSha: "abc1234" },
    baseShortSha: "abc1234",
    createdAt: 0,
    lastActivityAt: 0,
    threadCount,
    statusCounts: {},
  });
}

const ROOTS = [root("r1", "Canopy app", 6), root("r2", "Docs site", 1)];

async function renderInApp(ui: ReactNode) {
  const mock = createMockApi({ signedIn: true });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  // New root's dialog starts the chat in the active project, so the toolbar sits under one.
  const rootRoute = createRootRoute({ component: Outlet });
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/p/$projectId",
    component: () => ui,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([projectRoute]),
    history: createMemoryHistory({ initialEntries: [`/p/${MOCK_PROJECT_ID}`] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole("combobox", { name: "Root" });
  return { mock };
}

function toolbar(overrides: Partial<Parameters<typeof GraphToolbar>[0]> = {}) {
  const props = {
    rootId: undefined,
    roots: ROOTS,
    currentRootTitle: undefined,
    onSelectRoot: vi.fn<(rootId: string | undefined) => void>(),
    onRootCreated: vi.fn<(rootId: string) => void>(),
    ...overrides,
  };
  return { props, ui: <GraphToolbar {...props} /> };
}

describe("GraphToolbar", () => {
  it("lists All roots (N) first, then each root with its thread count", async () => {
    const { props, ui } = toolbar();
    await renderInApp(ui);
    const trigger = screen.getByRole("combobox", { name: "Root" });
    expect(trigger).toHaveTextContent("All roots (2)");

    await userEvent.click(trigger);
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "All roots (2)",
      "Canopy app6, 6 threads",
      "Docs site1, 1 thread",
    ]);
    await userEvent.click(options[2]!);
    expect(props.onSelectRoot).toHaveBeenCalledWith("r2");
  });

  it("shows the open root and goes back to all roots", async () => {
    const { props, ui } = toolbar({ rootId: "r1" });
    await renderInApp(ui);
    const trigger = screen.getByRole("combobox", { name: "Root" });
    expect(trigger).toHaveTextContent("Canopy app");
    await userEvent.click(trigger);
    await userEvent.click(await screen.findByRole("option", { name: "All roots (2)" }));
    expect(props.onSelectRoot).toHaveBeenCalledWith(undefined);
  });

  it("names a root the list does not have from the graph's HEAD", async () => {
    const { ui } = toolbar({ rootId: "stress-500", currentRootTitle: "Stress test" });
    await renderInApp(ui);
    expect(screen.getByRole("combobox", { name: "Root" })).toHaveTextContent("Stress test");
  });

  it("says Root not found for a root that neither the list nor the graph has", async () => {
    const { ui } = toolbar({ rootId: "gone", rootMissing: true });
    await renderInApp(ui);
    expect(screen.getByRole("combobox", { name: "Root" })).toHaveTextContent("Root not found");
  });

  it.each([
    { count: 0, label: "All roots (0)" },
    { count: 1, label: "All roots (1)" },
    { count: 40, label: "All roots (40)" },
  ])("lists $count roots as $label", async ({ count, label }) => {
    const roots = Array.from({ length: count }, (_, n) => root(`r${n}`, `Root ${n + 1}`, n));
    const { ui } = toolbar({ roots });
    await renderInApp(ui);
    const trigger = screen.getByRole("combobox", { name: "Root" });
    expect(trigger).toHaveTextContent(label);
    await userEvent.click(trigger);
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(count + 1);
    // No separator under "All roots" when there is nothing below it.
    expect(document.querySelectorAll("[data-slot=select-separator]")).toHaveLength(
      count > 0 ? 1 : 0,
    );
  });

  it("says All roots without a count while the roots load", async () => {
    const { ui } = toolbar({ roots: undefined });
    await renderInApp(ui);
    expect(screen.getByRole("combobox", { name: "Root" })).toHaveTextContent(/^All roots$/);
  });

  it("+ opens the create dialog and hands the new root's id back instead of opening its chat", async () => {
    const { props, ui } = toolbar();
    const { mock } = await renderInApp(ui);
    await userEvent.click(screen.getByRole("button", { name: "Plant a root" }));
    const dialog = await screen.findByRole("dialog", { name: "Plant a root" });
    await userEvent.type(within(dialog).getByLabelText("First message"), "Fix login");
    const send = within(dialog).getByRole("button", { name: "Send" });
    // Send waits for the project record, which names the repo.
    await waitFor(() => expect(send).toBeEnabled());
    await userEvent.click(send);

    await waitFor(() => expect(props.onRootCreated).toHaveBeenCalledTimes(1));
    expect(props.onRootCreated).toHaveBeenCalledWith(mock.state.roots[0]!.id);
  });

  it("hides New root when the page has its own create button", async () => {
    const { ui } = toolbar({ onRootCreated: undefined });
    await renderInApp(ui);
    expect(screen.queryByRole("button", { name: "Plant a root" })).toBeNull();
  });
});
