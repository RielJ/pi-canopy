import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { ThreadStatusChip } from "@/features/threads/status-chip";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { Link } from "@tanstack/react-router";
import { WrenchIcon } from "lucide-react";
import { isSettled, useImproveThreads } from "./queries";
import { RestartNote } from "./restart-note";

/** W13.3: the Improve threads under the composer, open ones first, Done and Dropped dimmed. */
export function ImproveList({ rootId }: { rootId: string | null }) {
  const threads = useImproveThreads(rootId);

  if (rootId !== null && threads.isPending) return <ImproveListSkeleton />;

  if (threads.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Can't load Improve threads</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-3">
          {errorMessage(threads.error)}
          <Button variant="outline" size="sm" onClick={() => void threads.refetch()}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const rows = threads.data ?? [];
  if (rows.length === 0) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <WrenchIcon />
          </EmptyMedia>
          {/* W13.3's text, split into the title and its description. */}
          <EmptyTitle>Nothing to improve yet.</EmptyTitle>
          <EmptyDescription>Describe a change above.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <ul aria-label="Improve threads" className="flex flex-col divide-y rounded-xl border">
      {rows.map((thread) => (
        <li key={thread.id}>
          <ImproveRow thread={thread} />
        </li>
      ))}
    </ul>
  );
}

function ImproveRow({ thread }: { thread: ChatListItem }) {
  const settled = isSettled(thread);
  const count = thread.messageCount;
  return (
    <Link
      from="/p/$projectId"
      to="/p/$projectId/improve/t/$threadId"
      params={{ threadId: thread.id }}
      data-settled={settled ? "" : undefined}
      className={cn(
        "flex min-h-14 flex-col gap-1.5 px-4 py-3 outline-none transition-colors focus-visible:bg-accent [@media(hover:hover)]:hover:bg-accent/60",
        settled && "opacity-60",
      )}
    >
      <span className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
        <span className="line-clamp-1 min-w-0 flex-1 font-medium break-all">{thread.title}</span>
        <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {count} {count === 1 ? "message" : "messages"}
          </span>
          <ThreadStatusChip status={thread.status} />
        </span>
      </span>
      <RestartNote thread={thread} />
    </Link>
  );
}

function ImproveListSkeleton() {
  return (
    <ul
      aria-label="Loading Improve threads"
      aria-busy
      className="flex flex-col divide-y rounded-xl border"
    >
      {[0, 1, 2].map((i) => (
        <li key={i} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-32 sm:ml-auto" />
        </li>
      ))}
    </ul>
  );
}
