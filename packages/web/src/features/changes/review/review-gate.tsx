import { CheckIcon, GitMergeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ErrorNote } from "@/features/feature-roots/feature-root-details";
import type { Review } from "./use-review";

const BUTTON = "shrink-0 pointer-coarse:h-11";

/** In the Changes header: the tree's progress, then Approve, then Graft (pi-kit RS-2, RS-3). */
export function ReviewGate({
  review: { view, base, approve, graft, isGrafting, isProposing },
}: {
  review: Review;
}) {
  if (view === undefined) return null;
  switch (view.state) {
    case "not_ready":
      return (
        <p className="min-w-0 truncate text-xs text-muted-foreground tabular-nums">
          {view.nodesDone} of {view.nodesTotal} <span className="max-sm:hidden">nodes </span>done
          <span className="max-lg:hidden"> · approve once every node is done</span>
        </p>
      );
    case "ready_for_review":
      return (
        <>
          <span className="shrink-0 text-xs text-muted-foreground max-sm:hidden">
            Ready for review
          </span>
          <Button
            type="button"
            size="sm"
            className={BUTTON}
            disabled={approve.isPending}
            onClick={() => approve.mutate()}
          >
            {approve.isPending ? <Spinner /> : <CheckIcon aria-hidden />}
            Approve
          </Button>
        </>
      );
    case "approved":
      return (
        <>
          <span className="flex shrink-0 items-center gap-1 text-xs text-status-done">
            <CheckIcon aria-hidden className="size-3.5" />
            <span className="max-sm:sr-only">Approved</span>
          </span>
          <Button
            type="button"
            size="sm"
            aria-label={`Graft into ${base}`}
            className={BUTTON}
            disabled={isGrafting || isProposing}
            onClick={graft}
          >
            {isGrafting ? <Spinner /> : <GitMergeIcon aria-hidden />}
            Graft<span className="max-w-40 truncate max-sm:hidden"> into {base}</span>
          </Button>
        </>
      );
    default: {
      const exhaustive: never = view;
      return exhaustive;
    }
  }
}

/** Under the header: why Approve or Graft did not go through. */
export function ReviewProblem({
  review: { view, approve, graftError, isProposing },
}: {
  review: Review;
}) {
  if (view === undefined) return null;
  const error = approve.error ?? graftError;
  if (error !== null) {
    return (
      <div className="border-b p-2 lg:px-4">
        <ErrorNote error={error} />
      </div>
    );
  }
  if (view.state !== "approved" || !isProposing) return null;
  return (
    <p role="note" className="border-b px-3 py-2 text-sm text-muted-foreground lg:px-4">
      The HEAD proposed more threads. Launch or discard the proposal before you graft.
    </p>
  );
}
