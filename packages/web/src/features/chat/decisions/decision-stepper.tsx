/**
 * Decision mode's blocking half (option1-rewrite.md, "Decision mode", slice 42c). What the agent
 * waits on replaces the composer as a stepper, one item at a time. Skip for now moves on; Write
 * instead sets every item aside and brings the composer back with a hint line whose Review
 * reopens the stepper. Nothing is pinned under the transcript: each item leaves a one-line marker
 * there that opens the stepper on it, and a receipt once the user resolved it.
 */
import { TERMINAL_CARDS_DOC } from "@pi-canopy/shared/terminal/terminal-api";
import type { CardAnswer } from "@pi-canopy/shared/engine/cards";
import type { OpenAskView } from "@pi-canopy/shared/journal/messaging";
import type { PendingApproval } from "@pi-canopy/shared/threads/approval";
import { type ReactNode, useMemo, useState } from "react";
import { useStore } from "zustand";
import type { ThreadSync } from "@/features/sync/thread-store";
import { CardBody, cardsOf, DeferredHint, StepperFrame } from "@/features/terminal/terminal-cards";
import { ApprovalCard } from "../approvals/approval-card";
import { AskCard } from "../asks/ask-card";
import {
  type DecisionItem,
  decisionItems,
  type Outcome,
  pendingItems,
  type Receipt,
  receiptOf,
} from "./decision-items";
import { SourceMarkers } from "./source-marker";

const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

function cardOutcome(answer: CardAnswer): Outcome {
  if (answer.kind === "reject") return "rejected";
  if (answer.kind === "approval") return answer.approve ? "approved" : "denied";
  return "answered";
}

/**
 * `instead`: the stepper while an item waits and the user has not set it aside. `hint`: the line
 * above the composer that reopens set-aside items. `markers`: the one-line markers and receipts
 * for the transcript's last row. Each is undefined when it has nothing to show.
 */
export function useDecisionStepper({
  threadId,
  ask,
  approvals,
  store,
}: {
  threadId: string;
  ask: OpenAskView | undefined;
  approvals: readonly PendingApproval[] | undefined;
  store: ThreadSync["store"];
}): { instead: ReactNode; hint: ReactNode; markers: ReactNode } {
  const doc = useStore(store, (state) => state.docs[TERMINAL_CARDS_DOC]);
  const cards = useMemo(() => cardsOf(doc), [doc]);
  const items = useMemo(() => decisionItems({ ask, approvals, cards }), [ask, approvals, cards]);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  // The item a marker opened; the stepper shows it first while it still waits.
  const [focus, setFocus] = useState<string | undefined>();
  const [receipts, setReceipts] = useState<readonly Receipt[]>([]);
  const pending = pendingItems(items, skipped);
  const current = pending.find((item) => item.key === focus) ?? pending[0];
  const deferred = items.length - pending.length;

  const resolve = (item: DecisionItem, outcome: Outcome) =>
    setReceipts((list) => [
      ...list.filter((receipt) => receipt.key !== item.key),
      receiptOf(item, outcome, TIME.format(new Date())),
    ]);
  const open = (key: string) => {
    setSkipped((set) => {
      const next = new Set(set);
      next.delete(key);
      return next;
    });
    setFocus(key);
  };
  const waiting = new Set(items.map((item) => item.key));

  return {
    instead:
      current === undefined ? undefined : (
        <StepperFrame
          position={items.indexOf(current) + 1}
          total={items.length}
          onSkip={() => {
            setSkipped((set) => new Set(set).add(current.key));
            setFocus(undefined);
          }}
          onWrite={() => {
            setSkipped(new Set(items.map((item) => item.key)));
            setFocus(undefined);
          }}
        >
          {/* A new item gets fresh form state. */}
          <DecisionBody key={current.key} threadId={threadId} item={current} onResolve={resolve} />
        </StepperFrame>
      ),
    hint:
      deferred > 0 && pending.length === 0 ? (
        <DeferredHint count={deferred} onReview={() => setSkipped(new Set())} />
      ) : undefined,
    markers:
      items.length === 0 && receipts.length === 0 ? undefined : (
        <SourceMarkers
          items={items}
          // A receipt shows once the server dropped its item.
          receipts={receipts.filter((receipt) => !waiting.has(receipt.key))}
          onOpen={open}
        />
      ),
  };
}

function DecisionBody({
  threadId,
  item,
  onResolve,
}: {
  threadId: string;
  item: DecisionItem;
  onResolve: (item: DecisionItem, outcome: Outcome) => void;
}) {
  switch (item.kind) {
    case "ask":
      return (
        <AskCard
          threadId={threadId}
          ask={item.ask}
          onAnswered={() => onResolve(item, "answered")}
        />
      );
    case "approval":
      return (
        <ApprovalCard
          threadId={threadId}
          approval={item.approval}
          onDecided={(approved) => onResolve(item, approved ? "approved" : "denied")}
        />
      );
    case "card":
      return (
        <CardBody card={item.card} onAnswered={(answer) => onResolve(item, cardOutcome(answer))} />
      );
    default: {
      const exhaustive: never = item;
      return exhaustive;
    }
  }
}
