/** What a node's last turn left for the user (F134). It parks nothing: only an open card or ask does. */
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import { isAwaited } from "../children/child-state";
import type { ThreadRecord } from "../records/thread-records";

const DEFAULT_MODE = defaultRunSettingsView().needsYouMode;

export type TurnResult =
  | { readonly kind: "failed"; readonly reason: string }
  /** It finished, and the user acts next. */
  | { readonly kind: "finished" };

/**
 * A finished turn is not the user's move when somebody else acts next: the parent a child reports
 * to, the children a node waits for, or canopy, which settles a node that reported. A lead also
 * asked the user nothing in a turn that only its nodes' messages started.
 */
function isUsersMove(thread: ThreadRecord, hasOpenChildren: () => boolean): boolean {
  if ((thread.runSettings.needsYouMode ?? DEFAULT_MODE) !== "text") return false;
  if (thread.reportedAt !== null) return false;
  if (isAwaited(thread) && thread.role !== "discuss") return false;
  if (thread.role === "lead" && thread.lastTurn?.by === "node") return false;
  return !hasOpenChildren();
}

export function turnResult(
  thread: ThreadRecord,
  hasOpenChildren: () => boolean,
  /** It shows the card that asks the user to close it, whoever started the turn. */
  asksToClose = false,
  /** When its tree was merged: the merge answered every turn that finished before it. */
  mergedAt?: number,
): TurnResult | undefined {
  const state = thread.lastTurn?.state;
  if (state === undefined || thread.lifecycle !== "active") return undefined;
  if (state.kind === "failed") return { kind: "failed", reason: state.message };
  if (state.kind !== "completed") return undefined;
  if (asksToClose) return { kind: "finished" };
  if (mergedAt !== undefined && state.endedAt <= mergedAt) return undefined;
  return isUsersMove(thread, hasOpenChildren) ? { kind: "finished" } : undefined;
}

/** The text of the newest reply that has one. */
export function lastReplyText(entries: readonly TranscriptEntry[]): string {
  for (const entry of entries.toReversed()) {
    if (entry.kind !== "assistant") continue;
    const text = entry.parts
      .flatMap((part) => (part.type === "text" ? [part.markdown] : []))
      .join("\n");
    if (text.trim() !== "") return text;
  }
  return "";
}
