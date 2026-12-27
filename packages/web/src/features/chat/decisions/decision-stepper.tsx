/**
 * Decision mode's blocking half (option1-rewrite.md, "Decision mode", slice 42c). What the agent
 * needs from the user replaces the composer as a stepper, one item at a time. A question does not:
 * one to another node has a card above the composer, one to the user is in the Needs-you dock. Skip for now moves on; Write
 * instead sets every item aside and brings the composer back with a hint line whose Review
 * reopens the stepper. Nothing is pinned under the transcript: each item leaves a one-line marker
 * there that opens the stepper on it, and a receipt once the user resolved it. Ready to build is
 * the exception: its card sits there whole, beside the composer.
 */
import type { CardAnswer } from "@pi-canopy/shared/cards/cards";
import type { NodeAsk } from "@pi-canopy/shared/tree/tree";
import { type ReactNode, useMemo, useState } from "react";
import { useStore } from "zustand";
import type { ThreadSync } from "@/features/sync/thread-store";
import { clockTime } from "@/lib/clock-time";
import { ApprovalCard } from "../approvals/approval-card";
import { AskCard } from "../asks/ask-card";
import { BuildChoiceCard } from "./build-card";
import { answerableCards, CardBody, DeferredHint, StepperFrame } from "./card-body";
import {
  type AskItem,
  askItem,
  type DecisionItem,
  decisionItems,
  type Outcome,
  pendingItems,
  type Receipt,
  receiptOf,
} from "./decision-items";
import { SourceMarkers } from "./source-marker";

function cardOutcome(answer: CardAnswer): Outcome {
  if (answer.kind === "reject") return "rejected";
  if (answer.kind === "approval") return answer.approve ? "approved" : "denied";
  return "answered";
}

/**
 * `instead`: the stepper while an item waits and the user has not set it aside, else undefined.
 * `hint`: above the composer, the question another node answers and the line that reopens
 * set-aside items. `markers`: the one-line markers and receipts for the transcript's last row.
 */
export function useDecisionStepper({
  threadId,
  projectId,
  ask,
  store,
}: {
  threadId: string;
  projectId: string | undefined;
  ask: NodeAsk | undefined;
  store: ThreadSync["store"];
}): { instead: ReactNode; hint: ReactNode; markers: ReactNode } {
  const decisionCards = useStore(store, (state) => state.cards);
  const cards = useMemo(() => answerableCards(decisionCards), [decisionCards]);
  const items = useMemo(() => decisionItems(cards), [cards]);
  const asked = useMemo(() => (ask === undefined ? undefined : askItem(ask)), [ask]);
  const build = cards.find((card) => card.kind === "build");
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  // The item a marker opened; the stepper shows it first while it still waits.
  const [focus, setFocus] = useState<string | undefined>();
  const [receipts, setReceipts] = useState<readonly Receipt[]>([]);
  const pending = pendingItems(items, skipped);
  const current = pending.find((item) => item.key === focus) ?? pending[0];
  const deferred = items.length - pending.length;

  const resolve = (item: DecisionItem | AskItem, outcome: Outcome) =>
    setReceipts((list) => [
      ...list.filter((receipt) => receipt.key !== item.key),
      receiptOf(item, outcome, clockTime(new Date())),
    ]);
  const open = (key: string) => {
    setSkipped((set) => {
      const next = new Set(set);
      next.delete(key);
      return next;
    });
    setFocus(key);
  };
  const waiting = new Set(
    [...items, ...(asked === undefined ? [] : [asked])].map(({ key }) => key),
  );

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
    hint: (
      <>
        {asked === undefined ? null : (
          <AskCard
            key={asked.key}
            threadId={threadId}
            ask={asked.ask}
            onAnswered={() => resolve(asked, "answered")}
          />
        )}
        {deferred > 0 && pending.length === 0 ? (
          <DeferredHint count={deferred} onReview={() => setSkipped(new Set())} />
        ) : null}
      </>
    ),
    markers:
      items.length === 0 && receipts.length === 0 && build === undefined ? undefined : (
        <>
          <SourceMarkers
            items={items}
            // A receipt shows once the server dropped its item.
            receipts={receipts.filter((receipt) => !waiting.has(receipt.key))}
            onOpen={open}
          />
          {build === undefined ? null : (
            <BuildChoiceCard key={build.key} card={build} projectId={projectId} />
          )}
        </>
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
