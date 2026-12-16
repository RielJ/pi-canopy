import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { TerminalTab } from "@pi-canopy/shared/contract/terminal/terminal-tab";
import { Link } from "@tanstack/react-router";
import { PlusIcon, XIcon } from "lucide-react";

const STATUS_DOT: Partial<Record<TerminalTab["status"], string>> = {
  running: "animate-pulse bg-status-building motion-reduce:animate-none",
  waiting: "bg-status-attention",
  error: "bg-status-failed",
};

const STATUS_LABEL: Partial<Record<TerminalTab["status"], string>> = {
  running: "running",
  waiting: "waiting for you",
  error: "failed",
};

/**
 * The project's Terminal tabs, one row in the header slot. Each tab links to its chat; ✕ closes it
 * (the session file stays in History); + opens a new one. The row scrolls sideways when it
 * overflows, so a phone keeps every tab reachable.
 */
export function TerminalTabStrip({
  projectId,
  tabs,
  activeId,
  onNew,
  onClose,
  creating,
}: {
  projectId: string;
  tabs: readonly TerminalTab[];
  activeId: string | undefined;
  onNew: () => void;
  onClose: (tab: TerminalTab) => void;
  creating: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <nav aria-label="Terminal tabs" className="flex min-w-0 items-center gap-1 overflow-x-auto">
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          const dot = STATUS_DOT[tab.status];
          const label = STATUS_LABEL[tab.status];
          return (
            <div
              key={tab.id}
              data-active={active ? "" : undefined}
              className={cn(
                "group flex h-8 max-w-56 shrink-0 items-center rounded-md text-sm text-muted-foreground transition-colors duration-150",
                "data-active:bg-muted data-active:text-foreground",
                "not-data-active:hover:bg-muted/60 not-data-active:hover:text-foreground",
              )}
            >
              <Link
                to="/p/$projectId/terminal/$tabId"
                params={{ projectId, tabId: tab.id }}
                aria-current={active ? "page" : undefined}
                title={tab.title}
                className="flex h-full min-w-0 items-center gap-2 rounded-md pr-1 pl-2.5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {dot === undefined ? null : (
                  <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dot)} />
                )}
                <span className="truncate">{tab.title}</span>
                {label === undefined ? null : <span className="sr-only">, {label}</span>}
              </Link>
              <button
                type="button"
                aria-label={`Close ${tab.title}`}
                onClick={() => onClose(tab)}
                className="mr-1 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 outline-none group-hover:opacity-100 group-data-active:opacity-100 hover:bg-background hover:text-foreground focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:opacity-100"
              >
                <XIcon aria-hidden className="size-3.5" />
              </button>
            </div>
          );
        })}
      </nav>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="New tab"
        disabled={creating}
        onClick={onNew}
        className="shrink-0 text-muted-foreground"
      >
        <PlusIcon aria-hidden />
      </Button>
    </div>
  );
}
