import { type CardAnswer, isAnswerableCard } from "@pi-canopy/shared/cards/cards";
import type { CheckoutView } from "@pi-canopy/shared/cards/project-cards";
import { splitBuilds } from "@pi-canopy/shared/cards/split";
import type { ThreadCardsMessage } from "@pi-canopy/shared/sync/sync";
import { mockContractRoute, mockError } from "./mock-route";
import type { ThreadView } from "./thread-fixtures";

export type CardsMockState = {
  /** Every valid `POST /api/cards/:cardId/answer`, in order. The id is the card's own. */
  cardAnswers: { cardId: string; answer: CardAnswer }[];
  /** The project folder every Ready to build card asks about. */
  checkout: CheckoutView;
};

export function cardsMockState(): CardsMockState {
  return {
    cardAnswers: [],
    checkout: {
      branch: "main",
      baseBranch: "main",
      files: [],
      total: 0,
      commitProblem: null,
      version: "v1",
    },
  };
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
          isAnswerableCard(card) && card.id === params.cardId ? [{ threadId, view, card }] : [],
        ),
      )[0];
      if (found === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No such card." });
      }
      const { threadId, view, card } = found;
      const { answer } = body;
      const cutsWorktree =
        answer.kind === "build" &&
        (answer.choice === "own_worktree" ||
          (card.kind === "build" &&
            card.split?.movesSession === true &&
            splitBuilds(answer.agents ?? [])));
      if (cutsWorktree) {
        const { total, version } = state.checkout;
        const { uncommitted } = answer;
        const isStale = uncommitted?.kind === "commit" && uncommitted.seen !== version;
        if (isStale || (uncommitted === undefined && total > 0)) {
          return mockError({
            status: 409,
            code: "conflict",
            message: "The files in the project folder changed. Check the list again.",
          });
        }
      }
      state.cardAnswers.push({ cardId: params.cardId, answer: body.answer });
      views[threadId] = { ...view, cards: view.cards.filter((open) => open.key !== card.key) };
      pushCards({ type: "thread.cards", id: threadId, upsert: [], remove: [card.key] });
      return { answer: body.answer, delivery: "now" };
    }),
    mockContractRoute("cardCheckout", async () => {
      await wait();
      return state.checkout;
    }),
  ];
}
