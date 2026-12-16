import type { ChatRow } from "@pi-canopy/shared/contract/threads/chat-list";
import { RotateCwIcon } from "lucide-react";

/** W13.6: a Build thread is Done once its branch merged into the base. */
export function needsRestart(thread: Pick<ChatRow, "mode" | "status">): boolean {
  return thread.mode === "build" && thread.status.kind === "done";
}

/** W13.6: the running server still has the old code until it restarts. */
export function RestartNote({ thread }: { thread: Pick<ChatRow, "mode" | "status"> }) {
  if (!needsRestart(thread)) return null;
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <RotateCwIcon aria-hidden className="size-3.5 shrink-0" />
      Restart pi-canopy to use this change.
    </span>
  );
}
