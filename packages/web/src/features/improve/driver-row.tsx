import { ThreadStatusChip } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import { type ThreadFacts, useThreadFacts } from "@/features/chat/header/thread-facts";
import type { DriverProgress, FeatureStatus } from "@pi-canopy/shared/contract/grow/grow";
import type { ChatRow } from "@pi-canopy/shared/contract/threads/chat-list";
import type { ThreadStatus } from "@pi-canopy/shared/contract/threads/thread-fields";
import { Link } from "@tanstack/react-router";
import { MessageSquareIcon, NetworkIcon, PauseIcon } from "lucide-react";
import { DriverTrees, driverProgressText, FEATURE_STATUS_LABEL } from "./driver-trees";
import { FeatureCompleteCard } from "./feature-complete-card";
import { isSettled } from "./queries";
import { RestartNote } from "./restart-note";

/** A driver's list row with its `thread.header`, which carries the driver's fields. */
export function DriverListRow({ row }: { row: ChatRow }) {
  return <DriverRow row={row} facts={useThreadFacts(row.id)} />;
}

/**
 * One driver on the Improve page (FR-I12). Line one: the title and the status chip, so the chips
 * line up down the list and the title keeps the width at 390 px. Line two: the message count and,
 * once launched, the progress and a link to the feature root's graph. Then the confirm section
 * while a completion waits (FR-I11). The title link covers the row (`after:inset-0`) and draws
 * the row's focus ring; the graph link and the confirm section sit above it instead of nesting
 * inside a link. Done and Dropped rows dim the title to the muted text color, which keeps it
 * above 4.5:1 (a row-wide opacity took the meta line under it).
 */
export function DriverRow({
  row,
  facts,
}: {
  row: ChatRow;
  /** The driver's `thread.header` and run settings; undefined until its first snapshot. */
  facts: ThreadFacts | undefined;
}) {
  const thread = { ...row, ...facts };
  const settled = isSettled(thread);
  const count = thread.messageCount;
  const driver = facts?.driver;
  const featureRootId = driver?.featureRootId;
  // Multi-tree Grow FR-V2: with several trees, each gets its own line instead of line two's
  // single-tree status, progress and links.
  const several = (driver?.trees?.length ?? 0) > 1;
  return (
    <div
      data-settled={settled ? "" : undefined}
      className="relative flex min-h-14 flex-col gap-1 px-4 py-3 transition-colors [@media(hover:hover)]:hover:bg-accent/60"
    >
      <span className="flex min-w-0 items-start gap-3">
        <Link
          from="/p/$projectId"
          to="/p/$projectId/improve/t/$threadId"
          params={{ threadId: thread.id }}
          title={thread.title}
          className={cn(
            "line-clamp-2 min-w-0 flex-1 font-medium wrap-anywhere outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset sm:line-clamp-1",
            settled && "text-muted-foreground",
          )}
        >
          {thread.title}
        </Link>
        <ThreadStatusChip status={rowStatus(thread)} className="mt-px shrink-0" />
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="tabular-nums">
          {count} {count === 1 ? "message" : "messages"}
        </span>
        {driver === undefined ? null : (
          <DriverMeta
            progress={several ? undefined : driver.progress}
            featureRootId={several ? undefined : featureRootId}
            featureStatus={several ? undefined : driver.featureStatus}
            autoWake={driver.autoWake}
          />
        )}
      </span>
      {several && driver?.trees !== undefined ? <DriverTrees trees={driver.trees} /> : null}
      {thread.pendingCompletion === undefined ? null : (
        <FeatureCompleteCard
          threadId={thread.id}
          summary={thread.pendingCompletion.summary}
          className="mt-2"
        />
      )}
      <RestartNote thread={thread} />
    </div>
  );
}

/**
 * The chip's status. A completion waiting for the user (FR-I11) reads Needs you, whatever the
 * driver's own status: the confirm section below asks the user to act, and an Idle chip beside it
 * said the opposite. The cause is `turn_finished`: the driver's turn ended on the completion.
 */
function rowStatus(thread: Pick<ThreadFacts, "status" | "pendingCompletion">): ThreadStatus {
  return thread.pendingCompletion === undefined
    ? thread.status
    : { kind: "needs_you", cause: "turn_finished" };
}

/** Line two after the message count, once the driver has launched (FR-I12). */
function DriverMeta({
  progress,
  featureRootId,
  featureStatus,
  autoWake,
}: {
  progress: DriverProgress | undefined;
  featureRootId: string | undefined;
  featureStatus: FeatureStatus | undefined;
  autoWake: boolean;
}) {
  return (
    <>
      {featureStatus === undefined ? null : (
        <span data-feature-status={featureStatus} className="font-medium text-foreground">
          Feature: {FEATURE_STATUS_LABEL[featureStatus]}
        </span>
      )}
      {progress === undefined ? null : (
        <span className="tabular-nums">{driverProgressText(progress)}</span>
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
      {featureRootId === undefined || featureStatus === undefined ? null : (
        // FR-D2: a HEAD-led feature is run from its HEAD's chat.
        <Link
          from="/p/$projectId"
          to="/p/$projectId/r/$rootId/t/$threadId"
          params={{ rootId: featureRootId, threadId: featureRootId }}
          className="relative z-10 -my-2 inline-flex min-h-8 items-center gap-1 font-medium text-foreground underline-offset-4 outline-none focus-visible:underline pointer-coarse:min-h-10 [@media(hover:hover)]:hover:underline"
        >
          <MessageSquareIcon aria-hidden className="size-3.5 shrink-0" />
          HEAD chat
        </Link>
      )}
      {autoWake ? null : (
        <span className="flex items-center gap-1">
          <PauseIcon aria-hidden className="size-3.5 shrink-0" />
          Auto-wake paused
        </span>
      )}
    </>
  );
}
