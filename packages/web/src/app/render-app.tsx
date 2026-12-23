import { createMockApi, type MockApiOptions } from "@/mocks/handlers";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { setupServer } from "msw/node";
import { VirtuosoMockContext } from "react-virtuoso";
import { createAppQueryClient } from "./query-client";
import { createAppRouter } from "./router";
// The router lazy-loads these. Importing them here transforms them when the harness loads, so a
// test's first visit to a route does not spend its `findBy` timeout on a cold transform.
import "./chats-route";
import "./graph-route";
import "./sessions-route";
import "./thread-route";

/** `path` under the mock app's start project: `inProject("/chats")` is `/p/p-canopy/chats`. */
export function inProject(path: string): string {
  return `/p/${MOCK_PROJECT_ID}${path === "/" ? "" : path}`;
}

/**
 * Test harness: the real router and query client against msw handlers. `path` may carry a
 * fragment; jsdom's `location` is set to it too, because the pair page reads `window.location`.
 * jsdom has no layout, so Virtuoso gets fixed sizes; without them the transcript lists no rows.
 */
export function renderApp({ path, api }: { path: string; api?: MockApiOptions }) {
  const mock = createMockApi(api);
  const server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });

  window.history.replaceState(null, "", path);
  const queryClient = createAppQueryClient();
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter({ queryClient, history });
  const view = render(
    <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </VirtuosoMockContext.Provider>,
  );
  return { ...view, mock, server, router, queryClient };
}
