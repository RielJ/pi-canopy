import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useRoots } from "@/features/threads/queries";
import type { ThreadFacts } from "@/features/chat/header/thread-facts";
import type { ClosedTreeView } from "@pi-canopy/shared/contract/threads/thread-summary";
import { ArchiveIcon, RotateCcwIcon } from "lucide-react";
import type { ReactNode } from "react";
import { closedTreeKind, closedTreeLabel, OUTCOME_LABEL } from "./close-tree";
import { useReopenTreeAction } from "./queries";

/**
 * In place of the composer on every thread of a closed tree (`POST /threads/:id/close-tree`): a
 * closed tree takes no messages. "Feature closed · Done" (or "Chat tree closed"), the reason when
 * one was given, Reopen (`POST /threads/:id/reopen-tree` on the closed root) and the thread's ⋯
 * menu, which the hidden composer toolbar would otherwise carry.
 */
export function ClosedTreeBanner({
  closed,
  thread,
  menu,
}: {
  closed: ClosedTreeView;
  thread: Pick<ThreadFacts, "driver"> | undefined;
  /** ⋯ Thread actions. */
  menu?: ReactNode;
}) {
  const { data: roots } = useRoots();
  const { reopen, pending } = useReopenTreeAction();
  const label = `${closedTreeLabel(closedTreeKind(closed, thread, roots))} · ${OUTCOME_LABEL[closed.outcome]}`;
  const title = roots?.find((root) => root.id === closed.rootId)?.title ?? "the tree";
  return (
    <div
      role="status"
      aria-label={label}
      className="flex items-center gap-2 rounded-xl border bg-muted/50 py-1.5 pr-1.5 pl-3"
    >
      <ArchiveIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col py-1">
        <p className="truncate text-sm font-medium">{label}</p>
        {closed.reason === null ? null : (
          <p className="truncate text-xs text-muted-foreground" title={closed.reason}>
            {closed.reason}
          </p>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        className="shrink-0 pointer-coarse:h-10"
        disabled={pending}
        onClick={() => reopen({ threadId: closed.rootId, title })}
      >
        {pending ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <RotateCcwIcon data-icon="inline-start" />
        )}
        Reopen
      </Button>
      {menu}
    </div>
  );
}
