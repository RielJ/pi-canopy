import type { ThreadId } from "@pi-canopy/shared/keys";
import { useState } from "react";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { ReadyItem } from "./drafts";

/** Sends one answer to the node that asked, as answered on the thread `from` (NY-3). */
function sendAnswer({ item: { card }, answer }: ReadyItem, from: ThreadId): Promise<unknown> {
  if (card.kind !== "ask") {
    return contractRequest("answerCard", { params: { cardId: card.id }, body: { answer, from } });
  }
  if (answer.kind !== "text") throw new Error("An ask takes a text answer.");
  return contractRequest("answerAsk", {
    params: { id: from },
    body: { askId: card.askId, answer: answer.text },
  });
}

/**
 * `sent`: the cards whose answer is on its way or arrived; the server takes them out of the view.
 * `errors`: why a card's answer did not arrive. Both by card key.
 */
export function useSendAnswers(from: ThreadId): {
  sent: ReadonlySet<string>;
  errors: ReadonlyMap<string, string>;
  send: (items: readonly ReadyItem[]) => void;
} {
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map());

  const sendOne = async (ready: ReadyItem): Promise<void> => {
    const { key } = ready.item.card;
    try {
      await sendAnswer(ready, from);
    } catch (error) {
      setErrors((all) => new Map(all).set(key, errorMessage(error)));
      setSent((all) => new Set([...all].filter((each) => each !== key)));
    }
  };

  return {
    sent,
    errors,
    send(items) {
      const keys = new Set(items.map(({ item }) => item.card.key));
      setSent((all) => new Set([...all, ...keys]));
      setErrors((all) => new Map([...all].filter(([key]) => !keys.has(key))));
      for (const ready of items) void sendOne(ready);
    },
  };
}
