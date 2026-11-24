import { APP_NAME } from "@/app/app-name";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useThreads } from "@/features/chat-list/queries";
import { useActiveProjectId } from "@/features/projects/active-project";
import { useImproveBadgeCount } from "@/features/improve/queries";
import { useNextRows } from "@/features/sync/sync-provider";
import { cn } from "@/lib/utils";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  ArchiveIcon,
  EllipsisIcon,
  InboxIcon,
  ListTodoIcon,
  MessagesSquareIcon,
  NetworkIcon,
  WrenchIcon,
} from "lucide-react";
import type { ComponentType, ReactNode } from "react";

type Section = "next" | "graph" | "tracker" | "improve" | "chats";

const SECTION_TITLE = {
  next: "Next",
  graph: "Graph",
  tracker: "Tracker",
  improve: "Improve",
  chats: "Chats",
} as const satisfies Record<Section, string>;

/**
 * `/next`, `/tracker` and `/improve` (with its chats) are their own sections; the chat list and every thread belong to Chats;
 * the graph routes (`/`, `/r/$rootId`) to Graph. Paths are read without their `/p/$projectId` prefix.
 */
export function sectionOf(fullPath: string): Section {
  const pathname = fullPath.replace(/^\/p\/[^/]+/, "") || "/";
  if (pathname.startsWith("/next")) return "next";
  if (pathname.startsWith("/tracker")) return "tracker";
  if (pathname.startsWith("/improve")) return "improve";
  return pathname.startsWith("/chats") || /^\/r\/[^/]+\/t\//.test(pathname) ? "chats" : "graph";
}

/** Threads that wait on the user (FR-12 `needs_you`), from the chat list the app already loads. */
function useNeedsYouCount(): number {
  const { data: threads } = useThreads(false);
  return threads?.filter((thread) => thread.status.kind === "needs_you").length ?? 0;
}

function NavItem({
  to,
  projectId,
  label,
  icon: Icon,
  active,
  badge = 0,
  badgeLabel,
}: {
  to:
    | "/p/$projectId"
    | "/p/$projectId/chats"
    | "/p/$projectId/next"
    | "/p/$projectId/tracker"
    | "/p/$projectId/improve";
  projectId: string;
  label: string;
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  active: boolean;
  badge?: number;
  badgeLabel?: string;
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
        "flex h-9 items-center gap-2.5 rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-10 pointer-coarse:min-w-10 pointer-coarse:justify-center",
        "data-active:bg-primary/12 data-active:text-primary",
        "not-data-active:hover:text-foreground",
      )}
    >
      <span className="relative flex">
        <Icon aria-hidden className="size-4" />
        {badge > 0 ? (
          <span
            aria-hidden
            className="absolute -top-2.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[0.625rem] leading-none font-semibold text-primary-foreground tabular-nums"
          >
            {badge > 99 ? "99+" : badge}
          </span>
        ) : null}
      </span>
      <span className="max-sm:sr-only">{label}</span>
      {badge > 0 && badgeLabel !== undefined ? (
        <span className="sr-only">, {badgeLabel}</span>
      ) : null}
    </Link>
  );
}

/**
 * Top bar plus content: the section title on the left, the nav and ⋯ on the right. One layout for
 * phone and desktop; on a phone the nav keeps its icons and badges and drops the labels.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const section = sectionOf(pathname);
  const projectId = useActiveProjectId();
  const needsYou = useNeedsYouCount();
  // W11.3: the Next badge counts its rows (`next.rows` on the all-roots graph topic).
  const nextCount = useNextRows().length;
  const improveCount = useImproveBadgeCount();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-10 border-b bg-background pt-[env(safe-area-inset-top)]">
        <div className="flex h-14 w-full items-center gap-2 pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] sm:gap-4 lg:pr-4 lg:pl-6">
          <span className="min-w-0 truncate text-lg font-semibold tracking-tight">
            {SECTION_TITLE[section]}
          </span>
          {projectId === undefined ? (
            <div className="ml-auto" />
          ) : (
            <nav aria-label="Main" className="ml-auto flex items-center gap-1">
              <NavItem
                projectId={projectId}
                to="/p/$projectId/next"
                label="Next"
                icon={InboxIcon}
                active={section === "next"}
                badge={nextCount}
                badgeLabel={`${nextCount} to do`}
              />
              <NavItem
                projectId={projectId}
                to="/p/$projectId"
                label="Graph"
                icon={NetworkIcon}
                active={section === "graph"}
              />
              <NavItem
                projectId={projectId}
                to="/p/$projectId/tracker"
                label="Tracker"
                icon={ListTodoIcon}
                active={section === "tracker"}
              />
              <NavItem
                projectId={projectId}
                to="/p/$projectId/improve"
                label="Improve"
                icon={WrenchIcon}
                active={section === "improve"}
                badge={improveCount}
                badgeLabel={`${improveCount} active`}
              />
              <NavItem
                projectId={projectId}
                to="/p/$projectId/chats"
                label="Chats"
                icon={MessagesSquareIcon}
                active={section === "chats"}
                badge={needsYou}
                badgeLabel={`${needsYou} need${needsYou === 1 ? "s" : ""} you`}
              />
            </nav>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                aria-label="More"
                className="text-muted-foreground pointer-coarse:size-10"
              >
                <EllipsisIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuLabel>{APP_NAME}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem asChild disabled={projectId === undefined}>
                  <Link
                    to="/p/$projectId/chats"
                    params={{ projectId: projectId ?? "" }}
                    search={{ archived: true }}
                  >
                    <ArchiveIcon aria-hidden />
                    Archived chats
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>
      <main className="flex flex-1 flex-col pb-[env(safe-area-inset-bottom)]">{children}</main>
    </div>
  );
}
