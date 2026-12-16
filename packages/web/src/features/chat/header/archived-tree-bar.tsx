import { useArchiveThread } from "@/features/thread-actions/archive";
import type { ArchivedAncestor } from "@pi-canopy/shared/contract/threads/thread-summary";
import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";

/**
 * Under the header of a thread whose tree is archived (spec §3): archiving a thread puts its whole
 * subtree away, so this thread is hidden from Chats, Next and the tracker and nothing in it starts.
 * Unarchive tree brings back `ancestor`, the nearest archived thread above; the thread lists then
 * refetch and the bar goes away. A thread further up that is archived too gets its own bar after.
 */
export function ArchivedTreeBar({ ancestor }: { ancestor: ArchivedAncestor }) {
  const archive = useArchiveThread();
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-2">
      <div
        role="status"
        aria-label="This tree is archived"
        className="flex items-center gap-3 rounded-lg bg-muted py-1.5 pr-1.5 pl-3 text-sm"
      >
        <ArchiveIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 truncate text-muted-foreground">
          This tree is archived under <span className="text-foreground">{ancestor.title}</span>
        </p>
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-medium outline-none hover:bg-foreground/10 focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:py-2.5"
          onClick={() => archive(ancestor, false)}
        >
          <ArchiveRestoreIcon aria-hidden className="size-3.5" />
          Unarchive tree
        </button>
      </div>
    </div>
  );
}
