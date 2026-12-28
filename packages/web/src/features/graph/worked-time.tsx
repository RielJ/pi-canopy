import type { WorkTime } from "@pi-canopy/shared/threads/thread-summary";
import { useNow } from "@/features/chat-list/use-now";

/** "<1m", "12m", "1h 05m". No seconds: a tree shows many of these at once. */
function formatMinutes(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * `· 12m`: how long the node has built or discussed, without idle time and waits. It counts on
 * while the node works. Its own component, so only it re-renders.
 */
export function WorkedTime({ work }: { work: WorkTime | undefined }) {
  const now = useNow();
  if (work === undefined) return null;
  const text = formatMinutes(
    work.ms + (work.since === undefined ? 0 : Math.max(0, now - work.since)),
  );
  return (
    <span title={`Worked for ${text}, idle time and waiting left out`} className="shrink-0">
      · {text}
    </span>
  );
}
