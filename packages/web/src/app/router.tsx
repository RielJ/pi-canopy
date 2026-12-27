import { AuthGate } from "@/features/auth/auth-gate";
import { PairPage } from "@/features/auth/pair-page";
import { takeWindowRestored } from "@/features/chat/transcript/scroll/window-restored";
import type { StatusGroup } from "@/features/graph/filter/filter";
import type { GraphSearch } from "@/features/graph/search";
import { validateAllSessionsSearch } from "@/features/sessions/all/all-rows";
import { SyncProvider } from "@/features/sync/sync-provider";
import { validateTrackerSearch } from "@/features/tracker/tracker-list";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
  type RouterHistory,
} from "@tanstack/react-router";
import { AppShell } from "./app-shell";
import { LayoutPrewarm } from "./layout-prewarm";
import { LegacyRedirect, ProjectLayout } from "./project-routes";
import { RoutePending } from "./route-pending";
import { z } from "zod";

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
        <LayoutPrewarm />
        <SyncProvider>
          <AppShell>
            <Outlet />
          </AppShell>
        </SyncProvider>
      </AuthGate>
    );
  },
});

/**
 * The graph routes' search params (W8): thread filter, view and focus. The values are listed here
 * rather than imported, because a runtime import of `@/features/graph` would pull React Flow and
 * ELK into the initial chunk. The type checks below keep the two lists equal.
 */
const STATUS_GROUP_VALUES = [
  "needs_you",
  "running",
  "queued",
  "waiting",
  "ready",
  "idle",
  "done",
  "dropped",
  "archived",
  "failed",
] as const satisfies readonly StatusGroup[];
type MissingStatusGroup = Exclude<StatusGroup, (typeof STATUS_GROUP_VALUES)[number]>;
const everyStatusGroupListed: [MissingStatusGroup] extends [never] ? true : never = true;

/** A hand-typed `?status=running` means a list of one. */
const oneOrMany = <T extends z.ZodType>(item: T) =>
  z.preprocess((value) => (typeof value === "string" ? [value] : value), z.array(item));

/** A bad value drops that one param instead of failing the route. */
const GraphSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  status: oneOrMany(z.enum(STATUS_GROUP_VALUES)).optional().catch(undefined),
  mode: oneOrMany(z.enum(["discuss", "build"]))
    .optional()
    .catch(undefined),
  hideSettled: z.literal(true).optional().catch(undefined),
  showMerged: z.literal(true).optional().catch(undefined),
  tag: oneOrMany(z.string().min(1)).optional().catch(undefined),
  view: z.enum(["graph", "list"]).optional().catch(undefined),
  focus: z.string().min(1).optional().catch(undefined),
});

function validateGraphSearch(search: Record<string, unknown>): GraphSearch {
  void everyStatusGroupListed;
  const { q, status, mode, hideSettled, showMerged, tag, view, focus } =
    GraphSearchSchema.parse(search);
  // Every key, even when undefined: the router spreads this over the raw params, so a key left
  // out here would keep its unvalidated value. The URL drops undefined keys when it serializes.
  return { q, status, mode, hideSettled, showMerged, tag, view, focus };
}

/**
 * A chat's search: `diff` names the changed file open in the centre column, and `node` the thread
 * whose change it is when that is not the chat's own (a head's child; side panel SP-18). `run`
 * names the background run open in the peek overlay, and `peek` its member, or `compare`.
 * `changes` opens the Changes view (`all`, or one node's id), narrowed to a `turn` or a `commit`.
 */
interface ChatSearch {
  diff?: string;
  node?: string;
  run?: string;
  peek?: string;
  changes?: string;
  turn?: number;
  commit?: string;
}

const ChatSearchSchema = z.object({
  diff: z.string().min(1).optional().catch(undefined),
  node: z.string().min(1).optional().catch(undefined),
  run: z.string().min(1).optional().catch(undefined),
  peek: z.string().min(1).optional().catch(undefined),
  changes: z.string().min(1).optional().catch(undefined),
  turn: z.number().int().positive().optional().catch(undefined),
  commit: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/)
    .optional()
    .catch(undefined),
});

function validateChatSearch(search: Record<string, unknown>): ChatSearch {
  // Every key, even when undefined, for the same reason as `validateGraphSearch`.
  const { diff, node, run, peek, changes, turn, commit } = ChatSearchSchema.parse(search);
  return { diff, node, run, peek, changes, turn, commit };
}

/** Home: every project, what waits for you, and folder search. */
const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  component: lazyRouteComponent(() => import("./home-route"), "HomeRoute"),
});

/**
 * Every pre-LF path (`/chats`, `/r/…`, `/next`, …) opens the same page under the last
 * project used on this device (FR-P4). The redirect needs the project list, so it runs in a
 * component under the session gate rather than in `beforeLoad`.
 */
const legacyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "$",
  component: LegacyRedirect,
});

/** Every page lives under its project (FR-P4). */
const projectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/p/$projectId",
  component: ProjectLayout,
});

const graphRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/",
  validateSearch: validateGraphSearch,
  component: lazyRouteComponent(() => import("./graph-route"), "GraphRoute"),
});

/** The Threads tab's old address. */
const chatsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/chats",
  validateSearch: validateAllSessionsSearch,
  beforeLoad: ({ params, search }) => {
    throw redirect({ to: "/p/$projectId/terminal/all", params, search, replace: true });
  },
});

/** The project's task list (tracker spec FR-R1–R12): search, chips, tags and the open sheet. */
const trackerRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/tracker",
  validateSearch: validateTrackerSearch,
  component: lazyRouteComponent(() => import("./tracker-route"), "TrackerRoute"),
});

const rootDetailRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/r/$rootId",
  validateSearch: validateGraphSearch,
  component: lazyRouteComponent(() => import("./graph-route"), "RootGraphRoute"),
});

const nextRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/next",
  component: lazyRouteComponent(() => import("./next-route"), "NextRoute"),
});

/** The Grow tab's old address. */
const improveRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/improve",
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/p/$projectId/terminal", params, replace: true });
  },
});

/** A Grow chat's old address: each one is a session of its own now, with the chat's id. */
const improveChatRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/improve/t/$threadId",
  validateSearch: validateChatSearch,
  beforeLoad: ({ params: { projectId, threadId }, search }) => {
    throw redirect({
      to: "/p/$projectId/r/$rootId/t/$threadId",
      params: { projectId, rootId: threadId, threadId },
      search,
      replace: true,
    });
  },
});

/** Terminals: the project's sessions on the left, the page on the right (sessions spec SE-3). */
const sessionsRoute = createRoute({
  getParentRoute: () => projectRoute,
  id: "sessions",
  component: lazyRouteComponent(() => import("./sessions-route"), "SessionsRoute"),
});

// The pages below have no component of their own: SessionsRoute reads the URL and shows them.
const threadRoute = createRoute({
  getParentRoute: () => sessionsRoute,
  path: "/r/$rootId/t/$threadId",
  validateSearch: validateChatSearch,
});

const terminalRoute = createRoute({
  getParentRoute: () => sessionsRoute,
  path: "/terminal",
});

const newSessionRoute = createRoute({
  getParentRoute: () => sessionsRoute,
  path: "/terminal/new",
});

const shellRoute = createRoute({
  getParentRoute: () => sessionsRoute,
  path: "/terminal/shell/$shellId",
});

const allSessionsRoute = createRoute({
  getParentRoute: () => sessionsRoute,
  path: "/terminal/all",
  validateSearch: validateAllSessionsSearch,
});

/** A Terminal tab from before tabs became sessions; goes to the session it became. */
const terminalTabRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/terminal/$tabId",
  component: lazyRouteComponent(() => import("./terminal-route"), "TerminalTabRoute"),
});

interface SettingsSearch {
  tab?: "global";
  /** `config` focuses the raw JSON editor (FR-U1 "Project config"). */
  section?: "config";
}

/**
 * Project settings, or global settings with `?tab=global` (FR-U1 "Project settings");
 * `?section=config` focuses the config editor (FR-U1 "Project config").
 */
const settingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/settings",
  validateSearch: (search: Record<string, unknown>): SettingsSearch => ({
    ...(search.tab === "global" ? { tab: "global" } : {}),
    ...(search.section === "config" ? { section: "config" } : {}),
  }),
  component: lazyRouteComponent(() => import("./settings-route-page"), "SettingsRoutePage"),
});

/** First-time project setup (pi-kit PS-1). */
const setupRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: "/setup",
  component: lazyRouteComponent(() => import("./setup-route"), "SetupRoute"),
});

const routeTree = rootRoute.addChildren([
  pairRoute,
  appRoute.addChildren([
    homeRoute,
    legacyRoute,
    projectRoute.addChildren([
      graphRoute,
      chatsRoute,
      trackerRoute,
      rootDetailRoute,
      nextRoute,
      improveRoute,
      improveChatRoute,
      sessionsRoute.addChildren([
        threadRoute,
        terminalRoute,
        allSessionsRoute,
        newSessionRoute,
        shellRoute,
      ]),
      terminalTabRoute,
      settingsRoute,
      setupRoute,
    ]),
  ]),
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
    // `/demo/` in the public demo build, `/` everywhere else (vite.config.ts `demoBase`).
    basepath: import.meta.env.BASE_URL,
    defaultPreload: "intent",
    defaultPendingComponent: RoutePending,
    // Asked once a page has rendered. A chat that was kept is back at its reader's place already.
    scrollRestoration: () => !takeWindowRestored(),
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
