import { PAGE_FRAME } from "@/features/chat/page-frame";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { SessionList } from "./session-list";

/**
 * Terminals: the session list on the left and one page beside it. Below 1024 px only one of them
 * shows: the list on `/terminal`, else the page.
 */
export function SessionsLayout({
  projectId,
  currentId,
  shownIds,
  page,
  children,
}: {
  projectId: string;
  /** The thread or shell on screen, if the page is one. */
  currentId: string | undefined;
  /** The threads and shells in every pane; more than the one while several are side by side. */
  shownIds: ReadonlySet<string>;
  page: "home" | "all" | "new" | "thread" | "shell";
  children: ReactNode;
}) {
  const isHome = page === "home";
  return (
    <div className={cn(PAGE_FRAME, "flex flex-1")}>
      <div
        className={cn(
          "min-w-0 flex-1 flex-col lg:sticky lg:top-[calc(var(--app-header-h)+1px+env(safe-area-inset-top))] lg:flex lg:h-[calc(100dvh-var(--app-header-h)-1px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] lg:w-76 lg:flex-none lg:border-r",
          isHome ? "flex" : "hidden",
        )}
      >
        <SessionList
          projectId={projectId}
          currentId={currentId}
          shownIds={shownIds}
          isNew={page === "new"}
        />
      </div>
      <div className={cn("min-w-0 flex-1 flex-col lg:flex", isHome ? "hidden" : "flex")}>
        {children}
      </div>
    </div>
  );
}
