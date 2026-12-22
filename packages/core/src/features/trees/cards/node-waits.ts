/**
 * What a node waits on, read from its open cards and asks. A node with one is parked: it is not
 * done, not reminded to report, and leaves its place in the wave to the next child.
 */
import type { DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { AskStore, StoredAsk } from "../asks/ask-store";
import type { ThreadRecords } from "../records/thread-records";
import type { CardStore } from "./card-store";

/** The wait a node's status shows. */
export type NodeWait =
  | {
      readonly kind: "user";
      readonly cause: "ask_user" | "approval";
      /** The harness holds the call, so the running turn does no work. */
      readonly isHeld: boolean;
    }
  | { readonly kind: "node"; readonly nodeId: ThreadId; readonly title: string }
  /** `handedOverFrom`: the title of the node the question was meant for. */
  | { readonly kind: "parent"; readonly handedOverFrom?: string };

export interface NodeWaits {
  isParked(threadId: ThreadId): boolean;
  waitOf(threadId: ThreadId): NodeWait | undefined;
  /** The open cards the node's page shows, oldest first. */
  cardsOf(threadId: ThreadId): DecisionCard[];
}

export function createNodeWaits({
  records,
  cards,
  asks,
}: {
  records: Pick<ThreadRecords, "getThread">;
  cards: Pick<CardStore, "hasOpen" | "list">;
  asks: Pick<AskStore, "hasOpen" | "list">;
}): NodeWaits {
  const openCards = (threadId: ThreadId) =>
    cards.list({ threadId }).filter(({ state }) => state.kind === "open");
  const openAsks = (threadId: ThreadId) =>
    asks.list({ threadId }).filter(({ state }) => state.kind === "open");
  const titleOf = (id: ThreadId): string => records.getThread(id)?.title || id;

  const askCard = ({ id, question, kind, to }: StoredAsk): DecisionCard => ({
    kind: "ask",
    key: `ask:${id}`,
    askId: id,
    question,
    askKind: kind,
    toTitle: to === null ? "you" : titleOf(to),
  });

  /** A wait on another node; `waiting_on_node` comes before `waiting_on_parent` in a status. */
  const nodeWait = (threadId: ThreadId, asked: readonly StoredAsk[]): NodeWait | undefined => {
    const parentId = records.getThread(threadId)?.parentId;
    const other = asked.find(({ to }) => to !== null && to !== parentId);
    if (other !== undefined && other.to !== null) {
      return { kind: "node", nodeId: other.to, title: titleOf(other.to) };
    }
    const parent = asked.find(({ to }) => to !== null);
    if (parent === undefined) return undefined;
    return parent.handedFrom === null
      ? { kind: "parent" }
      : { kind: "parent", handedOverFrom: titleOf(parent.handedFrom) };
  };

  return {
    isParked: (threadId) => cards.hasOpen(threadId) || asks.hasOpen(threadId),
    waitOf(threadId) {
      const asked = openAsks(threadId);
      const onNode = nodeWait(threadId, asked);
      if (onNode !== undefined) return onNode;
      const open = openCards(threadId);
      const [first] = open;
      if (first === undefined && asked.length === 0) return undefined;
      return {
        kind: "user",
        cause: first?.card.kind === "approval" ? "approval" : "ask_user",
        isHeld: open.some(({ card }) => card.kind === "approval" || card.origin === "harness"),
      };
    },
    cardsOf: (threadId) =>
      [
        ...openCards(threadId).map(({ card, createdAt }) => ({ card, createdAt })),
        ...openAsks(threadId).map((ask) => ({ card: askCard(ask), createdAt: ask.createdAt })),
      ]
        .toSorted((a, b) => a.createdAt - b.createdAt)
        .map(({ card }): DecisionCard => card),
  };
}
