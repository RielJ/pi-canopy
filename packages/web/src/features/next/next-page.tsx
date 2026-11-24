import type { NextRow } from "@pi-canopy/shared/api/views";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCheckIcon, ChevronRightIcon, PlayIcon } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "zustand";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { useGraphSubscription, useNextRows } from "@/features/sync/sync-provider";
import { RetryTurnButton } from "@/features/chat/transcript/retry-turn";
import { MetaLine, TrackerRowLayout } from "@/features/tracker/tracker-row";
import { apiRequest } from "@/lib/api/client";
import { nextRowHash, nextRowHint, nextRowKey, nextRowLabel, nextSections } from "./next-rows";

/**
 * Next (W11.2): what needs the user across every root, in groups (Needs you, Failed, Behind dep,
 * Plan to review, Ready). The rows come from `next.rows` on the all-roots graph topic.
 */
export function NextPage() {
  const graph = useGraphSubscription(undefined);
  const loaded = useStore(graph.store, (state) => state.loaded);
  const error = useStore(graph.store, (state) => state.error);
  const rows = useNextRows();
  const sections = nextSections(rows);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 py-4 pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] sm:py-6">
      <h1 className="sr-only">Next</h1>
      {error !== undefined && rows.length === 0 ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn't load what's next</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            {error}
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </AlertDescription>
        </Alert>
      ) : !loaded && rows.length === 0 ? (
        <p
          role="status"
          className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"
        >
          <Spinner />
          Loading…
        </p>
      ) : sections.length === 0 ? (
        <NothingNeedsYou />
      ) : (
        sections.map((section) => (
          <section
            key={section.group}
            aria-labelledby={`next-${section.group}`}
            className="flex flex-col gap-2"
          >
            <h2
              id={`next-${section.group}`}
              className="flex items-baseline gap-2 px-1 text-sm font-semibold tracking-tight"
            >
              {section.label}
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {section.rows.length}
              </span>
            </h2>
            <ul className="flex flex-col gap-px rounded-xl border p-1.5">
              {section.rows.map((row) => (
                <NextRowItem key={nextRowKey(row)} row={row} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function NextRowItem({ row }: { row: NextRow }) {
  return (
    <TrackerRowLayout
      shortId={row.shortId}
      title={row.title}
      rootId={row.rootId}
      threadId={row.threadId}
      hash={nextRowHash(row)}
      label={nextRowLabel(row)}
      meta={
        row.meta === "" ? undefined : (
          <MetaLine
            parts={[
              {
                key: "meta",
                node: (
                  <span aria-hidden dir="auto">
                    {row.meta}
                  </span>
                ),
              },
            ]}
          />
        )
      }
      hint={
        row.group === "ready" ? undefined : (
          <>
            <span className="max-sm:hidden">{nextRowHint(row)}</span>
            <ChevronRightIcon className="size-4" />
          </>
        )
      }
      actions={
        row.group === "ready" ? (
          <StartButton row={row} />
        ) : row.group === "failed" ? (
          <RetryTurnButton threadId={row.threadId} label={`Retry ${row.title}`} />
        ) : undefined
      }
    />
  );
}

/** Start sends the Ready thread's brief as its first message; the row leaves with `next.rows`. */
function StartButton({ row }: { row: NextRow }) {
  const start = useMutation({
    mutationFn: () => apiRequest("startThread", { params: { id: row.threadId }, body: {} }),
    onError: () => toast.error(`Couldn't start ${row.title}`),
  });
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={`Start ${row.title}`}
      disabled={start.isPending}
      className="h-9 pointer-coarse:h-11"
      onClick={() => start.mutate()}
    >
      {start.isPending ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <PlayIcon data-icon="inline-start" />
      )}
      Start
    </Button>
  );
}

function NothingNeedsYou() {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CheckCheckIcon />
        </EmptyMedia>
        <EmptyTitle>Nothing needs you.</EmptyTitle>
        <EmptyDescription>
          Every thread is running, waiting, or done. Questions, failures and plans to review show up
          here.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link from="/p/$projectId" to="/p/$projectId/chats">
            Open Chats
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
