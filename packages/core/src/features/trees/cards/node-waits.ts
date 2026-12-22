/**
 * What a node waits on, read from the open cards. A node with one is parked: it is not done, not
 * reminded to report, and leaves its place in the wave to the next child.
 */
import type { DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { CardStore } from "./card-store";

/** The wait a node's status shows. */
export type NodeWait = {
  readonly kind: "user";
  readonly cause: "ask_user" | "approval";
  /** The harness holds the call, so the running turn does no work. */
  readonly isHeld: boolean;
};

export interface NodeWaits {
  isParked(threadId: ThreadId): boolean;
  waitOf(threadId: ThreadId): NodeWait | undefined;
  /** The open cards the node's page shows, oldest first. */
  cardsOf(threadId: ThreadId): DecisionCard[];
}

export function createNodeWaits({
  cards,
}: {
  cards: Pick<CardStore, "hasOpen" | "list">;
}): NodeWaits {
  const openCards = (threadId: ThreadId) =>
    cards.list({ threadId }).filter(({ state }) => state.kind === "open");
  return {
    isParked: (threadId) => cards.hasOpen(threadId),
    waitOf(threadId) {
      const open = openCards(threadId);
      const [first] = open;
      if (first === undefined) return undefined;
      return {
        kind: "user",
        cause: first.card.kind === "approval" ? "approval" : "ask_user",
        isHeld: open.some(({ card }) => card.kind === "approval" || card.origin === "harness"),
      };
    },
    cardsOf: (threadId) => openCards(threadId).map(({ card }) => card),
  };
}
