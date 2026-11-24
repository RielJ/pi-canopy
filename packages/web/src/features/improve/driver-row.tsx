import { ThreadStatusChip } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import type { ChatListItem, DriverProgress } from "@pi-canopy/shared/api/views";
import { Link } from "@tanstack/react-router";
import { NetworkIcon, PauseIcon } from "lucide-react";
import { FeatureCompleteCard } from "./feature-complete-card";
import { isSettled } from "./queries";
import { RestartNote } from "./restart-note";

/** FR-I12: `3/7 nodes done · 1 need you`. */
export function driverProgressText({ done, total, needsYou }: DriverProgress): string {
  return `${done}/${total} nodes done · ${needsYou} need you`;
}

/**
 * One driver on the Improve page (FR-I12): title and status, then, once launched, its progress
 * and a link to the feature root's graph, then the confirm card while a completion waits (FR-I11).
 * The title link covers the row (`after:inset-0`), so the graph link and the card sit above it
 * instead of nesting inside a link.
 */
export function DriverRow({ thread }: { thread: ChatListItem }) {
  const settled = isSettled(thread);
  const count = thread.messageCount;
  const driver = thread.driver;
  const featureRootId = driver?.featureRootId;
  const hasMeta =
    driver !== undefined &&
    (driver.progress !== undefined || featureRootId !== undefined || !driver.autoWake);
  return (
    <div
      data-settled={settled ? "" : undefined}
      className={cn(
        "relative flex min-h-14 flex-col gap-1.5 px-4 py-3 transition-colors focus-within:bg-accent [@media(hover:hover)]:hover:bg-accent/60",
        settled && "opacity-60",
      )}
    >
      <span className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
        <Link
          from="/p/$projectId"
          to="/p/$projectId/improve/t/$threadId"
          params={{ threadId: thread.id }}
          className="line-clamp-1 min-w-0 flex-1 font-medium break-all outline-none after:absolute after:inset-0"
        >
          {thread.title}
        </Link>
        <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {count} {count === 1 ? "message" : "messages"}
          </span>
          <ThreadStatusChip status={thread.status} />
        </span>
      </span>
      {!hasMeta ? null : (
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {driver.progress === undefined ? null : (
            <span className="tabular-nums">{driverProgressText(driver.progress)}</span>
          )}
          {featureRootId === undefined ? null : (
            <Link
              from="/p/$projectId"
              to="/p/$projectId/r/$rootId"
              params={{ rootId: featureRootId }}
              className="relative z-10 -my-2 inline-flex min-h-8 items-center gap-1 font-medium text-foreground underline-offset-4 outline-none focus-visible:underline pointer-coarse:min-h-10 [@media(hover:hover)]:hover:underline"
            >
              <NetworkIcon aria-hidden className="size-3.5 shrink-0" />
              Feature graph
            </Link>
          )}
          {driver.autoWake ? null : (
            <span className="flex items-center gap-1">
              <PauseIcon aria-hidden className="size-3.5 shrink-0" />
              Auto-wake paused
            </span>
          )}
        </span>
      )}
      {thread.pendingCompletion === undefined ? null : (
        <FeatureCompleteCard
          threadId={thread.id}
          summary={thread.pendingCompletion.summary}
          className="mt-1"
        />
      )}
      <RestartNote thread={thread} />
    </div>
  );
}
