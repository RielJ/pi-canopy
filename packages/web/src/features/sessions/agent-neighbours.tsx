import { useChatRows } from "@/features/chat-list/queries";
import { SleepGlyph, StatusGlyph, TONE_TEXT } from "@/features/threads/status-chip";
import { useSyncClient } from "@/features/sync/sync-provider";
import { cn } from "@/lib/utils";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { useMemo } from "react";
import { neighboursOf, type SessionRow } from "./session-rows";
import { useWarmThreads } from "./use-warm-rows";

/**
 * Steps to the agent above or below this one in the session list, while the list is off screen
 * (PA-7). Nothing for a session without agents. A side with nobody stays empty, so the other one
 * never moves under the thumb. An agent always has a neighbour, so its row takes its height before
 * the list is here, and the transcript below does not move.
 */
export function AgentNeighbours({ threadId, rootId }: { threadId: string; rootId: string }) {
  const { data: threads, isPending } = useChatRows({ archived: false });
  const neighbours = useMemo(() => neighboursOf(threads ?? [], threadId), [threads, threadId]);
  useWarmThreads([neighbours?.next, neighbours?.previous].flatMap((row) => row?.thread.id ?? []));
  if (neighbours === undefined) {
    return isPending && threadId !== rootId ? (
      <div aria-hidden className="h-11 border-b box-content" />
    ) : null;
  }
  return (
    <nav aria-label="Agents in this session" className="grid grid-cols-2 border-b">
      <Neighbour row={neighbours.previous} side="previous" />
      <Neighbour row={neighbours.next} side="next" />
    </nav>
  );
}

function Neighbour({ row, side }: { row: SessionRow | undefined; side: "previous" | "next" }) {
  const client = useSyncClient();
  if (row === undefined) return <span />;
  const { thread, tone } = row;
  const isNext = side === "next";
  const Arrow = isNext ? ChevronRightIcon : ChevronLeftIcon;
  return (
    <Link
      from="/p/$projectId"
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ rootId: thread.rootId, threadId: thread.id }}
      // Stepping through agents is one visit: the browser's Back still leaves the session.
      replace
      // The finger is down: load it while the tap finishes.
      onPointerDown={() => void client.warm(thread.id)}
      aria-label={`${isNext ? "Next" : "Previous"}: ${thread.title}, ${formatThreadStatus(thread.status)}`}
      className={cn(
        "flex h-11 min-w-0 items-center gap-2 text-[13px] outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
        isNext ? "flex-row-reverse pl-2" : "pr-2",
      )}
    >
      <Arrow aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className={cn("shrink-0", TONE_TEXT[tone])}>
        {thread.sleep === "asleep" && tone === "neutral" ? (
          <SleepGlyph />
        ) : (
          <StatusGlyph tone={tone} />
        )}
      </span>
      <span className="truncate">{thread.title}</span>
    </Link>
  );
}
