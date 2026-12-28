/**
 * What a node waits on, read from its open cards and asks. A node with one is parked: it is not
 * done, not reminded to report, and leaves its place in the wave to the next child.
 */
import type { DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import type { AskStore, StoredAsk } from "../asks/ask-store";
import type { ThreadRecords } from "../records/thread-records";
import type { CardStore, StoredCard } from "./card-store";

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

/** The part of a graph node that shows its own waits. */
export type WaitBadges = Pick<TreeNode, "approvals" | "ask">;

/** A question of the node's own that it can withdraw. */
export type OpenQuestion = { readonly id: string; readonly question: string };

export interface NodeWaits {
  isParked(threadId: ThreadId): boolean;
  /** Whether its running turn stands still until the user settles a card, so it reads nothing. */
  isTurnHeld(threadId: ThreadId): boolean;
  waitOf(threadId: ThreadId): NodeWait | undefined;
  /** Its questions that are open to the user. No approvals: only the user settles those. */
  questionsToUser(threadId: ThreadId): OpenQuestion[];
  /** The open cards the node's page shows, oldest first. */
  cardsOf(threadId: ThreadId): DecisionCard[];
  /** Its open approvals, and the ask it has open with another node. */
  badgesOf(threadId: ThreadId): WaitBadges;
}

export const askCard = (
  { id, question, kind, to, handedFrom }: StoredAsk,
  titleOf: (id: ThreadId) => string,
): DecisionCard => ({
  kind: "ask",
  key: `ask:${id}`,
  askId: id,
  question,
  askKind: kind,
  toTitle: to === null ? "you" : titleOf(to),
  ...(to === null && handedFrom !== null ? { meantFor: titleOf(handedFrom) } : {}),
});

/** The harness holds the call the card is about. */
const holdsTurn = ({ card }: Pick<StoredCard, "card">): boolean =>
  card.kind === "approval" || (card.kind === "prompt" && card.origin === "harness");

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
    isTurnHeld: (threadId) => openCards(threadId).some(holdsTurn),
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
        isHeld: open.some(holdsTurn),
      };
    },
    questionsToUser: (threadId) => [
      ...openCards(threadId).flatMap(({ card, purpose }) =>
        purpose.kind === "askUser" ? [{ id: card.id, question: purpose.question }] : [],
      ),
      ...openAsks(threadId).flatMap(({ id, question, to }) =>
        to === null ? [{ id, question }] : [],
      ),
    ],
    cardsOf: (threadId) =>
      [
        ...openCards(threadId).map(({ card, createdAt }) => ({ card, createdAt })),
        ...openAsks(threadId).map((ask) => ({
          card: askCard(ask, titleOf),
          createdAt: ask.createdAt,
        })),
      ]
        .toSorted((a, b) => a.createdAt - b.createdAt)
        .map(({ card }): DecisionCard => card),
    badgesOf(threadId) {
      const approvals = openCards(threadId).flatMap(({ card }) =>
        card.kind === "approval" ? [{ id: card.id, tool: card.tool, reason: card.reason }] : [],
      );
      const [ask] = openAsks(threadId).flatMap(({ id, question, to }) =>
        to === null ? [] : [{ askId: id, question, toTitle: titleOf(to) }],
      );
      return {
        ...(approvals.length === 0 ? {} : { approvals }),
        ...(ask === undefined ? {} : { ask }),
      };
    },
  };
}
