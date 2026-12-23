/** Under a session's header: the sessions it started and how each is doing (GR-3). */
import type { StartedSessions } from "@pi-canopy/shared/threads/started-sessions";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { StatusGlyph, statusTone, TONE_TEXT } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";

export function StartedStrip({
  sessions,
  projectId,
}: {
  sessions: StartedSessions["sessions"];
  projectId: string;
}) {
  const id = useId();
  if (sessions.length === 0) return null;
  return (
    <nav
      aria-labelledby={id}
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2"
    >
      <h2 id={id} className="pr-1 text-[13px] text-muted-foreground">
        Started {sessions.length} {sessions.length === 1 ? "session" : "sessions"}
      </h2>
      <ul className="flex min-w-0 flex-wrap gap-2">
        {sessions.map(({ rootId, headId, title, status }) => {
          const tone = statusTone(status);
          return (
            <li key={rootId} className="min-w-0 max-w-60">
              <Link
                to="/p/$projectId/r/$rootId/t/$threadId"
                params={{ projectId, rootId, threadId: headId }}
                title={title}
                className="flex h-7 min-w-0 items-center gap-2 rounded-md border bg-card px-2.5 text-[13px] outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11"
              >
                <span className={cn("flex shrink-0", TONE_TEXT[tone])}>
                  <StatusGlyph tone={tone} />
                </span>
                <span className="min-w-0 truncate">{title}</span>
                <span className="sr-only">, {formatThreadStatus(status)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
