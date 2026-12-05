/**
 * Which kind of turn a submission started (tree workflow M1). It reads the request id the
 * lifecycle code gives each server-sent input, and imports every prefix from the file that sends
 * it, so renaming a prefix there cannot silently turn its turns into `user` ones here.
 */
import type { TurnKind } from "@pi-canopy/shared/tree-metrics/tree-metrics";
import { DRIVER_WAKE_REQUEST_PREFIX } from "@/features/improve/driver/driver-wake";
import { LAUNCH_PLAN_REQUEST_PREFIX } from "@/features/improve/driver/driver-tools";
import { PLAN_LAUNCH_REQUEST_PREFIX } from "@/features/plans/plan-service";
import { SIDE_QUEST_BRIEF_REQUEST_PREFIX } from "@/features/threads/forks/side-quest-briefs";
import { SPLIT_REQUEST_PREFIX } from "@/features/threads/forks/split";
import { AUTO_START_REQUEST_PREFIX } from "@/features/threads/lifecycle/auto-start";
import {
  ASK_REQUEST_PREFIX,
  LEGACY_ANSWER_REQUEST_PREFIX,
  SEND_REQUEST_PREFIX,
} from "@/features/journal/messaging/messaging";
import { VERDICT_REQUEST_PREFIX } from "@/features/threads/lifecycle/judge";
import {
  COMPLETION_PROMPT,
  DRIVER_COMPLETION_PROMPT,
  ROLL_UP_REQUEST_PREFIX,
  SYNTHESIS_REQUEST_PREFIX,
} from "@/features/threads/lifecycle/lifecycle";
import { AUTO_COMPLETE_REQUEST_PREFIX } from "@/features/threads/lifecycle/lifecycle-service";
import { REBASE_REQUEST_PREFIX } from "@/features/threads/lifecycle/rebase-cascade";
import { TREE_DONE_REQUEST_PREFIX } from "@/features/threads/lifecycle/tree-done";
import { BRIEF_UPDATE_REQUEST_PREFIX } from "@/features/threads/tree-edit/tree-edit";
import type { TurnStarter } from "@/features/threads/lifecycle/derive-status";

/** One submission that started a turn, with what the classifier needs about its thread. */
export type TurnStart = {
  /** Absent for a submission sent without one. */
  readonly requestId: string | undefined;
  /** The input's text; undefined for a `continue`. */
  readonly text: string | undefined;
  /** The thread is the tree's HEAD. */
  readonly head: boolean;
  readonly mode: "discuss" | "build";
  /** No earlier turn in this thread. */
  readonly first: boolean;
};

export type ClassifiedTurn = {
  readonly kind: TurnKind;
  /** A completion turn you started with Done, not the server's auto-complete. */
  readonly doneClick: boolean;
};

/** Server-sent request-id prefixes whose kind does not depend on the thread. */
const BY_PREFIX: readonly (readonly [prefix: string, kind: TurnKind])[] = [
  [SPLIT_REQUEST_PREFIX, "brief"],
  [SIDE_QUEST_BRIEF_REQUEST_PREFIX, "brief"],
  [AUTO_START_REQUEST_PREFIX, "build"],
  [PLAN_LAUNCH_REQUEST_PREFIX, "build"],
  [LAUNCH_PLAN_REQUEST_PREFIX, "build"],
  [AUTO_COMPLETE_REQUEST_PREFIX, "completion"],
  [ROLL_UP_REQUEST_PREFIX, "roll_up"],
  [TREE_DONE_REQUEST_PREFIX, "head_wake"],
  [DRIVER_WAKE_REQUEST_PREFIX, "head_wake"],
  [ASK_REQUEST_PREFIX, "question"],
  // Answers from before C5a; a `reply` now wakes the parked asker inside its own turn.
  [LEGACY_ANSWER_REQUEST_PREFIX, "answer"],
  [SEND_REQUEST_PREFIX, "message"],
  [VERDICT_REQUEST_PREFIX, "reopen"],
  [REBASE_REQUEST_PREFIX, "rebase"],
  [BRIEF_UPDATE_REQUEST_PREFIX, "nudge"],
];

const COMPLETION_TEXTS: readonly string[] = [COMPLETION_PROMPT, DRIVER_COMPLETION_PROMPT];

/**
 * Whether a node or the server sent the input under `requestId` (a child question or report, a
 * relayed answer, a wake), or you did (your message, Done, Start). Only the request id counts: a
 * server-sent input always carries one of the prefixes above.
 */
export function turnStarterOf(requestId: string | undefined): TurnStarter {
  if (requestId === undefined) return "you";
  if (requestId.startsWith(SYNTHESIS_REQUEST_PREFIX)) return "node";
  return BY_PREFIX.some(([prefix]) => requestId.startsWith(prefix)) ? "node" : "you";
}

export function classifyTurn(turn: TurnStart): ClassifiedTurn {
  const { requestId, text } = turn;
  if (requestId !== undefined) {
    // A synthesis settles the HEAD's fork group, or a sub-head reads its children to judge them.
    if (requestId.startsWith(SYNTHESIS_REQUEST_PREFIX)) {
      return { kind: turn.head ? "fork_settle" : "judge", doneClick: false };
    }
    const found = BY_PREFIX.find(([prefix]) => requestId.startsWith(prefix));
    if (found !== undefined) return { kind: found[1], doneClick: false };
  }
  // Done sends the completion prompt under your own request id.
  if (text !== undefined && COMPLETION_TEXTS.includes(text)) {
    return { kind: "completion", doneClick: true };
  }
  // Start sends a build node its brief under your own request id.
  if (turn.first && turn.mode === "build" && !turn.head) {
    return { kind: "build", doneClick: false };
  }
  return { kind: "user", doneClick: false };
}
