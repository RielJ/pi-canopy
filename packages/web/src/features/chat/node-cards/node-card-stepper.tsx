/**
 * A pi node's extension dialogs on its thread page (option1-rewrite.md slice 33). The node's view
 * carries its open dialog cards as the `canopy.cards` doc, the doc a Terminal tab uses, so the
 * Terminal's card stepper replaces the composer here too. Approval cards are not in that doc: the
 * graph node carries them and `ApprovalCards` shows them.
 */
import { TERMINAL_CARDS_DOC } from "@pi-canopy/shared/terminal/terminal-api";
import { type ReactNode, useMemo, useState } from "react";
import { useStore } from "zustand";
import type { ThreadSync } from "@/features/sync/thread-store";
import {
  CardStepper,
  cardsOf,
  DeferredHint,
  stepperCards,
} from "@/features/terminal/terminal-cards";

/**
 * `instead`: the stepper while a card waits and the user has not set it aside. `above`: the hint
 * that reopens set-aside cards. Both undefined on a thread with no open dialog cards.
 */
export function useNodeCardStepper(store: ThreadSync["store"]): {
  instead: ReactNode | undefined;
  above: ReactNode | undefined;
} {
  const doc = useStore(store, (state) => state.docs[TERMINAL_CARDS_DOC]);
  const cards = useMemo(() => cardsOf(doc), [doc]);
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());
  const pending = stepperCards(cards, skipped);
  const deferred = cards.length - pending.length;
  return {
    instead:
      pending.length === 0 ? undefined : (
        <CardStepper
          cards={pending}
          total={cards.length}
          onSkip={(card) => setSkipped((set) => new Set(set).add(card.id))}
          onWrite={() => setSkipped(new Set(cards.map((card) => card.id)))}
        />
      ),
    above:
      deferred > 0 && pending.length === 0 ? (
        <DeferredHint count={deferred} onReview={() => setSkipped(new Set())} />
      ) : undefined,
  };
}
