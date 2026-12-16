import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import { setupServer } from "msw/node";
import { useEffect } from "react";
import { afterAll, beforeAll, expect, it } from "vitest";
import { SyncProvider, useGraphSubscription } from "@/features/sync/sync-provider";
import type { GraphSync } from "@/features/sync/graph-store";
import { graphNode, graphPatch } from "@/mocks/graph-mock";
import { createMockApi } from "@/mocks/handlers";
import { CHAT_ROWS_REFETCH_MS, useChatRows } from "../queries";

const server = setupServer(...createMockApi({ signedIn: true }).handlers);
let trackerRequests = 0;
beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
  server.events.on("request:start", ({ request }) => {
    if (new URL(request.url).pathname.endsWith("/tracker")) trackerRequests += 1;
  });
});
afterAll(() => server.close());

/** The graph topic the rows follow, handed to the test once the page mounted. */
const mounted: { graph: GraphSync | undefined } = { graph: undefined };

function Rows() {
  const graph = useGraphSubscription(undefined);
  useEffect(() => {
    mounted.graph = graph;
  }, [graph]);
  const rows = useChatRows({ archived: false });
  return (
    <p aria-label="rows">{rows.data === undefined ? "loading" : `${rows.data.length} rows`}</p>
  );
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it("refetches the rows once at the start and once at the end of a burst of graph patches", async () => {
  const root = createRootRoute();
  const page = createRoute({ getParentRoute: () => root, path: "/", component: Rows });
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SyncProvider>
        <RouterProvider router={router} />
      </SyncProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByLabelText("rows").textContent).toMatch(/\d+ rows/));
  await waitFor(() => expect(mounted.graph?.store.getState().loaded).toBe(true));
  // Let the refetch for the first graph load finish, so the burst starts from a quiet list.
  await act(() => pause(CHAT_ROWS_REFETCH_MS * 2));
  const before = trackerRequests;

  // What a streaming run sends: one patch per message, each moving `lastActivityAt`, each in its
  // own socket message. Ten of them fit well inside one refetch window.
  for (let at = 1; at <= 10; ++at) {
    await act(async () => {
      mounted.graph?.applyPatch(
        graphPatch({ upsertNodes: [graphNode("burst", { lastActivityAt: at })] }),
      );
      await pause(5);
    });
  }
  await act(() => pause(CHAT_ROWS_REFETCH_MS * 2));

  // The first patch refetches at once; the last one is covered by one more when the burst ends.
  expect(trackerRequests - before).toBe(2);
});
