import type { CardAnswer } from "@pi-canopy/shared/cards/cards";
import type { ThreadCardsMessage } from "@pi-canopy/shared/sync/sync";
import { mockContractRoute, mockError } from "./mock-route";
import type { ThreadView } from "./thread-fixtures";

export type CardsMockState = {
  /** Every valid `POST /api/cards/:cardId/answer`, in order. The id is the card's own. */
  cardAnswers: { cardId: string; answer: CardAnswer }[];
};

export function cardsMockState(): CardsMockState {
  return { cardAnswers: [] };
}

/** A card is open while a thread view (`threadView({ cards })`) carries it; answering drops it. */
export function cardsHandlers({
  state,
  wait,
  pushCards,
}: {
  state: CardsMockState & { threadViews: Record<string, ThreadView> };
  wait: () => Promise<void>;
  /** Sends a `thread.cards` to the thread's subscribers. */
  pushCards: (message: ThreadCardsMessage) => void;
}) {
  return [
    mockContractRoute("answerCard", async ({ params, body }) => {
      await wait();
      const views = state.threadViews;
      const found = Object.entries(views).flatMap(([threadId, view]) =>
        view.cards.flatMap((card) =>
          (card.kind === "prompt" || card.kind === "approval") && card.id === params.cardId
            ? [{ threadId, view, card }]
            : [],
        ),
      )[0];
      if (found === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such card." });
      }
      const { threadId, view, card } = found;
      state.cardAnswers.push({ cardId: params.cardId, answer: body.answer });
      views[threadId] = { ...view, cards: view.cards.filter((open) => open.key !== card.key) };
      pushCards({ type: "thread.cards", id: threadId, upsert: [], remove: [card.key] });
      return { answer: body.answer, delivery: "now" };
    }),
  ];
}
