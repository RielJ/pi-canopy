import { DOT_TONE } from "@/features/lineage/lineage-list";
import { statusTone } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";

/** A node's status as a dot; the status itself is written or spoken next to it. */
export function StatusDot({ status }: { status: ThreadStatus }) {
  return (
    <span
      aria-hidden
      className={cn("size-1.5 shrink-0 rounded-full", DOT_TONE[statusTone(status)])}
    />
  );
}
