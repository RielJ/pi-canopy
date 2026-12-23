import { DemoBanner, IS_DEMO } from "@/app/demo-banner";
import { CountBadge } from "@/components/ui/count-badge";
import { AppMenu } from "@/features/app-menu/app-menu";
import { useThreads } from "@/features/chat-list/queries";
import { PAGE_FRAME } from "@/features/chat/page-frame";
import { useActiveProjectId } from "@/features/projects/active-project";
import { useImproveBadgeCount, useImproveRoot } from "@/features/improve/queries";
import { chatsNeedsYouCount, isChatsRow } from "@/features/chat-list/chat-rows";
import { useNextRows } from "@/features/sync/sync-provider";
import { useTrackerBadgeCount } from "@/features/tracker/tracker-badge";
import { HeaderSlotProvider, HeaderSlotTarget } from "@/lib/header-slot";
import {
  CanopyIcon,
  CanopyMark,
  GrowIcon,
  SeedIcon,
  ThreadsIcon,
  YourTurnIcon,
} from "@/lib/icons/canopy-icons";
import { cn } from "@/lib/utils";
import { Link, useRouterState } from "@tanstack/react-router";
import { SquareTerminalIcon } from "lucide-react";
import { useId, type ComponentType, type ReactNode } from "react";

type Section =
  "next" | "graph" | "tracker" | "improve" | "chats" | "terminal" | "settings" | "setup";

const SECTION_TITLE = {
  next: "Your turn",
  graph: "Canopy",
  tracker: "Seeds",
  improve: "Grow",
  chats: "Threads",
  terminal: "Terminal",
  settings: "Settings",
  setup: "Set up",
} as const satisfies Record<Section, string>;

/**
 * `/next`, `/tracker` and `/improve` (with its chats) are their own sections; the chat list and every thread belong to Chats;
 * the graph routes (`/`, `/r/$rootId`) to Graph. `/settings` and `/setup` have no nav tab (FR-U2). Paths are read
 * without their `/p/$projectId` prefix.
 */
export function sectionOf(fullPath: string): Section {
  const pathname = fullPath.replace(/^\/p\/[^/]+/, "") || "/";
  if (pathname.startsWith("/settings")) return "settings";
  if (pathname.startsWith("/setup")) return "setup";
  if (pathname.startsWith("/next")) return "next";
  if (pathname.startsWith("/tracker")) return "tracker";
  if (pathname.startsWith("/improve")) return "improve";
  if (pathname.startsWith("/terminal")) return "terminal";
  return pathname.startsWith("/chats") || /^\/r\/[^/]+\/t\//.test(pathname) ? "chats" : "graph";
}

/**
 * Threads that wait on the user (FR-12 `needs_you`), from the chat list the app already loads,
 * counted over the rows Chats shows (`chatsNeedsYouCount`): never the Improve root's threads, nor
 * an archived or closed tree's.
 */
function useNeedsYouCount(): number {
  const { data: threads } = useThreads(false);
  const improveRootId = useImproveRoot().data;
  return threads === undefined ? 0 : chatsNeedsYouCount(threads, improveRootId);
}

/**
 * Graph threads with a Build run going (`building`), over the rows Chats shows: never the Improve
 * root's threads, nor an archived or closed tree's. The Canopy tab pulses while this is above 0.
 */
function useBuildingCount(): number {
  const { data: threads } = useThreads(false);
  const improveRootId = useImproveRoot().data;
  if (threads === undefined) return 0;
  return threads.filter(
    (row) => row.status.kind === "building" && isChatsRow(row, { archived: false, improveRootId }),
  ).length;
}

function NavItem({
  to,
  projectId,
  label,
  icon: Icon,
  active,
  badge = 0,
  badgeLabel,
  activity,
}: {
  to:
    | "/p/$projectId"
    | "/p/$projectId/chats"
    | "/p/$projectId/next"
    | "/p/$projectId/tracker"
    | "/p/$projectId/improve"
    | "/p/$projectId/terminal";
  projectId: string;
  label: string;
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  active: boolean;
  badge?: number;
  badgeLabel?: string;
  /**
   * Work going on behind the tab, such as "2 building": a pulsing dot on the icon's corner, the
   * same dot a building node's card shows, and this text for screen readers.
   */
  activity?: string;
}) {
  return (
    <Link
      to={to}
      params={{ projectId }}
      // `/p/$projectId` prefixes every page: fuzzy matching would mark Graph on all of them.
      // `active` decides; exact matching only agrees with it.
      activeOptions={{ exact: true, includeSearch: false }}
      data-active={active ? "" : undefined}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-9 min-w-9 shrink-0 items-center justify-center gap-2.5 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors duration-150 outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 max-sm:px-0 pointer-coarse:h-11 pointer-coarse:min-w-11",
        "data-active:bg-primary/12 data-active:text-primary",
        "not-data-active:hover:bg-muted/60 not-data-active:hover:text-foreground",
      )}
    >
      {/* Phone: the count sits on the icon's corner. Desktop: a pill after the label, so it never
          covers the first letter. */}
      <span className="relative flex">
        <Icon aria-hidden className="size-4" />
        {activity === undefined ? null : (
          <span
            aria-hidden
            data-testid="nav-activity-dot"
            className="absolute -top-0.5 -right-0.5 size-1.5 animate-pulse rounded-full bg-status-building ring-2 ring-background motion-reduce:animate-none"
          />
        )}
        <CountBadge count={badge} className="absolute -top-2 -right-2.5 sm:hidden" />
      </span>
      <span className="max-sm:sr-only">{label}</span>
      <CountBadge count={badge} className="-ml-1 max-sm:hidden" />
      {badge > 0 && badgeLabel !== undefined ? (
        <span className="sr-only">, {badgeLabel}</span>
      ) : null}
      {activity === undefined ? null : <span className="sr-only">, {activity}</span>}
    </Link>
  );
}

/** The Tracker nav item with its badge: the Ready count, hidden at 0. */
function TrackerNavItem({ projectId, active }: { projectId: string; active: boolean }) {
  const ready = useTrackerBadgeCount(projectId);
  return (
    <NavItem
      projectId={projectId}
      to="/p/$projectId/tracker"
      label="Seeds"
      icon={SeedIcon}
      active={active}
      badge={ready}
      badgeLabel={`${ready} ready`}
    />
  );
}

/**
 * Top bar plus content: the section title on the left, the nav and ⋯ on the right. One layout for
 * phone and desktop; on a phone the nav keeps its icons and badges and drops the labels. A page's
 * own controls (`HeaderSlot`) take a second header row in the same frame, so they line up under the
 * title on the left and under the nav on the right.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const section = sectionOf(pathname);
  const projectId = useActiveProjectId();
  const needsYou = useNeedsYouCount();
  // W11.3: the Next badge counts its rows (`next.rows` on the all-roots graph topic).
  const nextCount = useNextRows().length;
  const improveCount = useImproveBadgeCount();
  const building = useBuildingCount();
  const titleId = useId();
  return (
    <HeaderSlotProvider>
      <div className="flex min-h-dvh flex-col">
        <header
          aria-labelledby={titleId}
          className="sticky top-0 z-10 border-b bg-background pt-[env(safe-area-inset-top)]"
        >
          {IS_DEMO ? <DemoBanner /> : null}
          {/* The page frame, so the title and the last control line up with the chat page's outer
            columns; the bottom rule stays full width. */}
          <div
            className={cn(
              PAGE_FRAME,
              "flex min-h-14 flex-wrap items-center gap-x-2 gap-y-2 pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] has-[[data-header-slot]:not(:empty)]:pb-2 sm:gap-x-4 sm:pr-[max(1rem,env(safe-area-inset-right))] lg:px-6",
            )}
          >
            <span className="flex h-14 shrink-0 items-center gap-2.5">
              <CanopyMark className="size-6 shrink-0" />
              <span id={titleId} className="page-title">
                {SECTION_TITLE[section]}
              </span>
            </span>
            <HeaderSlotTarget className="order-last min-w-0 basis-full empty:hidden" />
            {projectId === undefined ? (
              <div className="ml-auto" />
            ) : (
              <nav
                aria-label="Main"
                className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-1"
              >
                <NavItem
                  projectId={projectId}
                  to="/p/$projectId/next"
                  label="Your turn"
                  icon={YourTurnIcon}
                  active={section === "next"}
                  badge={nextCount}
                  badgeLabel={`${nextCount} to do`}
                />
                <NavItem
                  projectId={projectId}
                  to="/p/$projectId/chats"
                  label="Threads"
                  icon={ThreadsIcon}
                  active={section === "chats"}
                  badge={needsYou}
                  badgeLabel={`${needsYou} need${needsYou === 1 ? "s" : ""} you`}
                />
                <NavItem
                  projectId={projectId}
                  to="/p/$projectId"
                  label="Canopy"
                  icon={CanopyIcon}
                  active={section === "graph"}
                  activity={building > 0 ? `${building} building` : undefined}
                />
                <TrackerNavItem projectId={projectId} active={section === "tracker"} />
                <NavItem
                  projectId={projectId}
                  to="/p/$projectId/improve"
                  label="Grow"
                  icon={GrowIcon}
                  active={section === "improve"}
                  badge={improveCount}
                  badgeLabel={`${improveCount} active`}
                />
                <NavItem
                  projectId={projectId}
                  to="/p/$projectId/terminal"
                  label="Terminal"
                  icon={SquareTerminalIcon}
                  active={section === "terminal"}
                />
              </nav>
            )}
            <AppMenu projectId={projectId} />
          </div>
        </header>
        <main className="flex flex-1 flex-col pb-[env(safe-area-inset-bottom)]">{children}</main>
      </div>
    </HeaderSlotProvider>
  );
}
