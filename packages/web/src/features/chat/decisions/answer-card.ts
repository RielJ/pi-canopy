import type { CardAnswer, CardId } from "@pi-canopy/shared/cards/cards";
import { useMutation } from "@tanstack/react-query";
import { contractRequest } from "@/lib/api/client";

/** The card leaves through `thread.cards` once the server stored the answer. */
export function useAnswerCard(cardId: CardId) {
  return useMutation({
    mutationKey: ["answerCard", cardId],
    mutationFn: (answer: CardAnswer) =>
      contractRequest("answerCard", { params: { cardId }, body: { answer } }),
  });
}
