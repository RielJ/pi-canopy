import { AuthGate, PairPage } from "@/features/auth";
import { ChatListPage } from "@/features/chat-list";
import { SyncProvider } from "@/features/sync";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  type RouterHistory,
} from "@tanstack/react-router";
import { AppShell } from "./app-shell";
import { PlaceholderPanel } from "./placeholder-panel";

export interface RouterContext {
  queryClient: QueryClient;
}

/**
 * Code-based routes (spec §5.6). Five routes do not earn the router plugin's codegen step and its
 * generated file; `createRoute` still types every path and param.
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
  component: () => (
    <PlaceholderPanel title="Graph" milestone="M3">
      The root and its branches as a graph land in M3. Open the chat list for now.
    </PlaceholderPanel>
  ),
});

export interface ChatsSearch {
  archived?: boolean;
}

const chatsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/chats",
  validateSearch: (search: Record<string, unknown>): ChatsSearch =>
    search.archived === true || search.archived === "true" ? { archived: true } : {},
  component: function ChatsRoute() {
    const { archived } = chatsRoute.useSearch();
    const navigate = chatsRoute.useNavigate();
    return (
      <ChatListPage
        archived={archived === true}
        onArchivedChange={(next) =>
          void navigate({ search: next ? { archived: true } : {}, replace: true })
        }
      />
    );
  },
});

const rootDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/r/$rootId",
  component: function RootDetailRoute() {
    const { rootId } = rootDetailRoute.useParams();
    return (
      <PlaceholderPanel title="Root graph" milestone="M3">
        The graph for root <code className="font-mono text-foreground">{rootId}</code> lands in M3.
      </PlaceholderPanel>
    );
  },
});

const threadRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/r/$rootId/t/$threadId",
  component: function ThreadRoute() {
    const { threadId } = threadRoute.useParams();
    return (
      <PlaceholderPanel title="Chat" milestone="M1.9">
        The chat for thread <code className="font-mono text-foreground">{threadId}</code> lands in
        M1.9.
      </PlaceholderPanel>
    );
  },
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
    scrollRestoration: true,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
