import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { ChevronDownIcon, type LucideIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

/** The Overview's folds; each one's open state is remembered under its own key. */
export type FoldName = "checklist" | "context" | "tools" | "owns" | "skills" | "seeds" | "commands";

function storageKey(fold: FoldName, threadId: string): string {
  return `pi-canopy.thread-panel.fold.${fold}.${threadId}`;
}

function readOpen(key: string, defaultOpen: boolean): boolean {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? defaultOpen : stored === "1";
  } catch {
    return defaultOpen;
  }
}

/** Open or closed, remembered per fold and thread on this device (SP-9); `defaultOpen` until toggled. */
function useRememberedOpen({
  fold,
  threadId,
  defaultOpen,
}: {
  fold: FoldName;
  threadId: string;
  defaultOpen: boolean;
}) {
  const key = storageKey(fold, threadId);
  const [open, setOpen] = useState(() => readOpen(key, defaultOpen));
  const change = (next: boolean) => {
    try {
      localStorage.setItem(key, next ? "1" : "0");
    } catch {
      // Storage full or blocked: it still toggles, it is just not remembered.
    }
    setOpen(next);
  };
  return [open, change] as const;
}

/**
 * One Overview section: a full-width header (icon, title, one-line summary, chevron on the right)
 * over a body that starts at the icon's edge, so an open fold has no empty gutter on its left.
 */
export function Fold({
  fold,
  threadId,
  icon: Icon,
  title,
  summary,
  defaultOpen = false,
  children,
}: {
  fold: FoldName;
  threadId: string;
  icon: LucideIcon;
  title: string;
  /** What the section holds, readable while it is closed ("3/5", "43% · $1.84"). */
  summary?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useRememberedOpen({ fold, threadId, defaultOpen });
  const titleId = useId();
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="border-b border-border/70">
      <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-md px-1.5 py-2 text-left text-small hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none pointer-coarse:py-3">
        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span id={titleId} className="font-medium">
          {title}
        </span>
        {summary === undefined ? null : (
          <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground tabular-nums">
            {summary}
          </span>
        )}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground/60 transition-transform duration-150 motion-reduce:transition-none",
            summary === undefined && "ml-auto",
            !open && "-rotate-90",
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent
        role="region"
        aria-labelledby={titleId}
        className="px-1.5 pb-3.5 text-small"
      >
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** A count or note in a fold's summary that needs attention ("2 waiting", "1 off"). */
export function Attention({ children }: { children: ReactNode }) {
  return <span className="text-amber-600 dark:text-amber-400">{children}</span>;
}
