import { createMockApi } from "@/mocks/handlers";
import type { CreateRootResponse } from "@pi-canopy/shared/api/endpoints";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreateRootDialog } from "./create-root-dialog";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

/** The dialog open on `/`, inside a router and a query client, against the msw mock API. */
async function renderDialog(onCreated?: (root: CreateRootResponse) => void) {
  const mock = createMockApi({ signedIn: true });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <CreateRootDialog open onOpenChange={() => {}} onCreated={onCreated} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const dialog = await screen.findByRole("dialog", { name: "New chat" });
  await userEvent.type(within(dialog).getByLabelText("Title"), "Fix login");
  await userEvent.type(within(dialog).getByLabelText("Repo path"), "/Users/dev/code/app");
  await userEvent.click(within(dialog).getByRole("button", { name: "Start chat" }));
  return { mock, router };
}

describe("CreateRootDialog onCreated", () => {
  it("opens the new root's HEAD chat when no callback is given", async () => {
    const { mock, router } = await renderDialog();
    await waitFor(() => expect(mock.state.roots).toHaveLength(1));
    const id = mock.state.roots[0]!.id;
    await waitFor(() => expect(router.state.location.pathname).toBe(`/r/${id}/t/${id}`));
  });

  it("runs the callback instead of navigating", async () => {
    const onCreated = vi.fn<(root: CreateRootResponse) => void>();
    const { mock, router } = await renderDialog(onCreated);
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(onCreated.mock.calls[0]?.[0].root.id).toBe(mock.state.roots[0]!.id);
    expect(router.state.location.pathname).toBe("/");
  });
});
