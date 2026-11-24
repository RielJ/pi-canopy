import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { render } from "@testing-library/react";
import type { ReactNode } from "react";

/** The project every component test renders under. */
export const TEST_PROJECT_ID = "p-test";

/** The thread page stand-in: names the thread a link opened. */
function TestThreadPage() {
  const { threadId } = useParams({ strict: false });
  return <p>chat {threadId}</p>;
}

/**
 * Renders `ui` at `/p/<TEST_PROJECT_ID>` inside a small router with a query client. App links
 * resolve `/p/$projectId/…` from the current project (FR-P4), so a component with links needs that
 * route above it. `/p/$projectId/r/$rootId/t/$threadId` renders "chat <threadId>".
 */
export function renderInProject(
  ui: ReactNode,
  { queryClient = new QueryClient() }: { queryClient?: QueryClient } = {},
) {
  const rootRoute = createRootRoute({ component: Outlet });
  const projectRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/p/$projectId",
    component: Outlet,
  });
  const pageRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "/",
    component: () => ui,
  });
  const threadRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "/r/$rootId/t/$threadId",
    component: TestThreadPage,
  });
  const history = createMemoryHistory({ initialEntries: [`/p/${TEST_PROJECT_ID}`] });
  const router = createRouter({
    routeTree: rootRoute.addChildren([projectRoute.addChildren([pageRoute, threadRoute])]),
    history,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, history };
}

/** The href of a thread under the test project. */
export function testThreadHref(rootId: string, threadId: string): string {
  return `/p/${TEST_PROJECT_ID}/r/${rootId}/t/${threadId}`;
}
