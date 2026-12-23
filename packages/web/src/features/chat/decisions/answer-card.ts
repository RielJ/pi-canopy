import type { CardAnswer, CardId } from "@pi-canopy/shared/cards/cards";
import { useMutation, useQuery } from "@tanstack/react-query";
import { contractRequest } from "@/lib/api/client";

/** The card leaves through `thread.cards` once the server stored the answer. */
export function useAnswerCard(cardId: CardId) {
  return useMutation({
    mutationKey: ["answerCard", cardId],
    mutationFn: (answer: CardAnswer) =>
      contractRequest("answerCard", { params: { cardId }, body: { answer } }),
  });
}

/** The project folder an open Ready to build card asks about. Refetch it before relying on it. */
export function useCardCheckout({ cardId, enabled }: { cardId: CardId; enabled: boolean }) {
  return useQuery({
    queryKey: ["cardCheckout", cardId],
    queryFn: ({ signal }) => contractRequest("cardCheckout", { params: { cardId }, signal }),
    enabled,
  });
}
