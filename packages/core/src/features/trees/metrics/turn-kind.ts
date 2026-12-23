/**
 * What started a turn, from the key canopy posted its message under. The first part of the key says
 * who wrote it, so the text is never read.
 */
import type { TurnKind } from "@pi-canopy/shared/metrics/tree-metrics";
import { outboxKeyOf } from "../sessions/node-outbox";

const KINDS: Readonly<Record<string, TurnKind>> = {
  "child-start": "build",
  ask: "question",
  "ask-answer": "answer",
  "ask-user": "answer",
  "card-answer": "answer",
  "ask-reminder": "nudge",
  pull: "fork_settle",
  report: "roll_up",
  complete: "roll_up",
  "child-branch": "roll_up",
  review: "review",
  "node-move": "message",
  "node-update": "message",
};

/** `requestId` is undefined for a message canopy did not write. */
export function turnKindOf(requestId: string | undefined): TurnKind {
  const key = requestId === undefined ? undefined : outboxKeyOf(requestId);
  if (key === undefined) return "user";
  // A started session's first message (`build-choice/start-sessions.ts`).
  if (key.endsWith(":brief")) return "brief";
  // Any other note of canopy: a child stopped, was dropped or cannot be reached.
  return KINDS[key.slice(0, key.indexOf(":"))] ?? "head_wake";
}
