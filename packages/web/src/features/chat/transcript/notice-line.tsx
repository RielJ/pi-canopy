import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/** A system line in the transcript: centred text between two rules. */
export function NoticeLine({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <p className="flex items-center gap-3 text-xs text-muted-foreground" data-role="notice">
      <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
      <span className="max-w-[85%] min-w-0 text-center text-pretty">
        <Icon aria-hidden className="mr-1.5 inline size-3.5 align-[-0.2em]" />
        {children}
      </span>
      <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
    </p>
  );
}
