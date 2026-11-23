import { AuthGate, PairPage } from "@/features/auth";
import { SyncProvider } from "@/features/sync";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  type RouterHistory,
} from "@tanstack/react-router";
import { AppShell } from "./app-shell";
import { RoutePending } from "./route-pending";

export interface RouterContext {
  queryClient: QueryClient;
}

/**
 * Code-based routes (spec §5.6). Five routes do not earn the router plugin's codegen step and its
 * generated file; `createRoute` still types every path and param.
 *
 * The page of every route under the shell is a lazy chunk (`lazyRouteComponent`): the initial chunk
 * holds only the shell, the session gate and sync. The chat list, the thread view and the graph each
 * load on first visit (or on link hover, through `defaultPreload: "intent"`).
 */
const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
});

const pairRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pair",
  component: PairPage,
});

/** Everything except `/pair` needs a session. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "app",
  component: function AppLayout() {
    return (
      <AuthGate>
        <SyncProvider>
          <AppShell>
            <Outlet />
          </AppShell>
        </SyncProvider>
      </AuthGate>
    );
  },
});

const graphRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: lazyRouteComponent(() => import("./graph-route"), "GraphRoute"),
});

export interface ChatsSearch {
  archived?: boolean;
}

const chatsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/chats",
  validateSearch: (search: Record<string, unknown>): ChatsSearch =>
    search.archived === true || search.archived === "true" ? { archived: true } : {},
  component: lazyRouteComponent(() => import("./chats-route"), "ChatsRoute"),
});

const rootDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/r/$rootId",
  component: lazyRouteComponent(() => import("./graph-route"), "RootGraphRoute"),
});

const threadRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/r/$rootId/t/$threadId",
  component: lazyRouteComponent(() => import("./thread-route"), "ThreadRoute"),
});

const routeTree = rootRoute.addChildren([
  pairRoute,
  appRoute.addChildren([graphRoute, chatsRoute, rootDetailRoute, threadRoute]),
]);

export function createAppRouter({
  queryClient,
  history,
}: {
  queryClient: QueryClient;
  history?: RouterHistory;
}) {
  return createRouter({
    routeTree,
    context: { queryClient },
    history,
    defaultPreload: "intent",
    defaultPendingComponent: RoutePending,
    scrollRestoration: true,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
