import type { NextRow } from "@pi-canopy/shared/api/views";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCheckIcon, PlayIcon } from "lucide-react";
import { toast } from "sonner";
import { useStore } from "zustand";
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
import { MetaLine, TrackerRowLayout } from "@/features/tracker/tracker-row";
import { apiRequest } from "@/lib/api/client";
import { nextRowHash, nextRowKey, nextRowLabel, nextSections } from "./next-rows";

/**
 * Next (W11.2): what needs the user across every root, in groups (Needs you, Failed, Behind dep,
 * Plan to review, Ready). The rows come from `next.rows` on the all-roots graph topic.
 */
export function NextPage() {
  const graph = useGraphSubscription(undefined);
  const loaded = useStore(graph.store, (state) => state.loaded);
  const rows = useNextRows();
  const sections = nextSections(rows);

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col py-3 pr-[max(0.75rem,env(safe-area-inset-right))] pl-[max(0.75rem,env(safe-area-inset-left))]">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-background">
        {!loaded && rows.length === 0 ? (
          <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            Loading…
          </div>
        ) : sections.length === 0 ? (
          <NothingNeedsYou />
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="flex flex-col gap-3 p-1.5">
              {sections.map((section) => (
                <section key={section.group} aria-labelledby={`next-${section.group}`}>
                  <h2
                    id={`next-${section.group}`}
                    className="flex items-baseline gap-2 px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground"
                  >
                    {section.label}
                    <span className="tabular-nums">{section.rows.length}</span>
                  </h2>
                  <ul className="flex flex-col gap-px">
                    {section.rows.map((row) => (
                      <NextRowItem key={nextRowKey(row)} row={row} />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </div>
        )}
      </div>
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
      actions={row.group === "ready" ? <StartButton row={row} /> : undefined}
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
    <Empty className="min-h-0 flex-1">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CheckCheckIcon />
        </EmptyMedia>
        <EmptyTitle>Nothing needs you.</EmptyTitle>
        <EmptyDescription>Every thread is running, waiting, or done.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link from="/p/$projectId" to="/p/$projectId/tracker">
            Open the Tracker
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
