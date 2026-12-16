import { Badge } from "@/components/ui/badge";
import { LockIcon } from "lucide-react";
import type { ReactNode } from "react";

const READ_ONLY = "Made with the old engine. You can read it, but it takes no more messages.";

/** On the root row of a Durable tree archived read-only (option1-rewrite.md S45). */
export function ArchivedChip({ className }: { className?: string }) {
  return (
    <Badge variant="outline" className={className} title={READ_ONLY}>
      <LockIcon data-icon="inline-start" className="text-muted-foreground" />
      Archived
    </Badge>
  );
}

/**
 * In place of the composer on every thread of an archived Durable tree: it takes no messages, so
 * the banner says why and carries the thread's ⋯ menu, which the hidden composer toolbar would.
 */
export function ArchivedTreeBanner({ menu }: { menu?: ReactNode }) {
  return (
    <div
      role="status"
      aria-label="Archived tree, read-only"
      className="flex items-center gap-2 rounded-xl border bg-muted/50 py-1.5 pr-1.5 pl-3"
    >
      <LockIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col py-1">
        <p className="truncate text-sm font-medium">Archived · read-only</p>
        <p className="text-xs text-pretty text-muted-foreground">{READ_ONLY}</p>
      </div>
      {menu}
    </div>
  );
}
