import { Button } from "@/components/ui/button";
import { type PanelState, ResponsivePanel } from "@/components/ui/responsive-panel";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeTime } from "@/features/chat-list/relative-time";
import { useNow } from "@/features/chat-list/use-now";
import { errorMessage } from "@/lib/api/errors";
import type {
  TerminalHistoryEntry,
  TerminalSessionHolder,
} from "@pi-canopy/shared/contract/terminal/terminal-tab";
import { GitForkIcon } from "lucide-react";
import { useTerminalHistory } from "./queries";

/** Who else writes a session, in a row's meta line and a read-only tab's notice. */
export function holderLabel(holder: TerminalSessionHolder): string {
  // pi is the only harness today; a second one needs its name from the tab or entry.
  return holder.by === "harness" ? `pi in a terminal (pid ${holder.pid})` : "another canopy tab";
}

/** A History row's title: pi's session name, else its first message. */
function titleOf(entry: TerminalHistoryEntry): string {
  return entry.name ?? (entry.firstMessage.trim() || "Empty session");
}

/**
 * History: the sessions in pi's folder for the project's checkout, newest first, including ones a
 * `pi` in a terminal started. A row switches to the tab showing it, or resumes it in a new tab. A
 * file another pi is writing opens read-only; its row also offers Fork, a new tab on a copy.
 */
export function TerminalHistory({
  projectId,
  panel,
  onOpen,
  busy,
}: {
  projectId: string;
  panel: PanelState;
  onOpen: (entry: TerminalHistoryEntry, how: { fork: boolean }) => void;
  /** A tab is opening: rows wait. */
  busy: boolean;
}) {
  const history = useTerminalHistory(projectId, { enabled: panel.open });
  const now = useNow();

  let body;
  if (history.isError) {
    body = (
      <p role="alert" className="text-sm text-destructive">
        History didn't load: {errorMessage(history.error)}
      </p>
    );
  } else if (history.data === undefined) {
    body = (
      <div aria-hidden className="flex flex-col gap-2">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    );
  } else if (history.data.length === 0) {
    body = (
      <p className="text-sm text-muted-foreground">
        No sessions yet. A tab or a <code className="font-mono text-xs">pi</code> run in this
        checkout saves one here.
      </p>
    );
  } else {
    body = (
      <ul aria-label="Past sessions" className="-mx-2 flex flex-col">
        {history.data.map((entry) => {
          const title = titleOf(entry);
          const meta = [
            formatRelativeTime(entry.modifiedAt, now),
            `${entry.messageCount} ${entry.messageCount === 1 ? "message" : "messages"}`,
          ];
          let state: string | undefined;
          if (entry.openTabId !== undefined) state = "open in a tab";
          else if (entry.busy !== undefined) state = `${holderLabel(entry.busy)}, read-only`;
          return (
            <li key={entry.resumeId} className="group flex items-center gap-1 rounded-md">
              <button
                type="button"
                disabled={busy}
                title={entry.resumeId}
                onClick={() => onOpen(entry, { fork: false })}
                className="flex min-h-12 min-w-0 flex-1 flex-col items-start justify-center gap-0.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
              >
                <span className="w-full truncate text-sm font-medium">{title}</span>
                <span className="flex w-full min-w-0 gap-1.5 text-xs text-muted-foreground tabular-nums">
                  <span className="shrink-0">{meta.join(" · ")}</span>
                  {state === undefined ? null : (
                    <span
                      className={
                        entry.openTabId === undefined
                          ? "truncate text-status-attention"
                          : "truncate text-foreground"
                      }
                    >
                      · {state}
                    </span>
                  )}
                </span>
              </button>
              {entry.busy === undefined ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={`Fork ${title} into a new tab`}
                  onClick={() => onOpen(entry, { fork: true })}
                  className="shrink-0 text-muted-foreground"
                >
                  <GitForkIcon aria-hidden />
                  Fork
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <ResponsivePanel
      panel={panel}
      title="History"
      description="Past pi sessions in this project's checkout. Pick one to resume it in a tab."
    >
      {body}
    </ResponsivePanel>
  );
}
