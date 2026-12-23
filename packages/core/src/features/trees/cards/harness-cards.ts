/**
 * The asks and approvals a node's harness raised, as cards. The harness holds the call until the
 * answer comes, so its turn's end withdraws the ones still open: nothing waits for them any more.
 */
import { CARD_MAX_OPTIONS, CARD_TEXT_MAX, type CardPrompt } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { HarnessEvent } from "@/features/harness/port/events";
import type { CardAnswers } from "./answer-card";
import type { CardStore } from "./card-store";
import { clipCardText } from "./card-text";

type AskEvent = Extract<HarnessEvent, { type: "askRequested" }>;

/** Options a card cannot hold go in its text: a cut one would not match what the harness offered. */
export function promptOf({
  question,
  options,
}: Pick<AskEvent, "question" | "options">): CardPrompt {
  if (options.length === 0) return { kind: "input", title: clipCardText(question) };
  const fits =
    options.length <= CARD_MAX_OPTIONS && options.every((each) => each.length <= CARD_TEXT_MAX);
  if (fits) {
    return {
      kind: "select",
      title: clipCardText(question),
      options: options.map((label) => ({ label })),
      multiSelect: false,
    };
  }
  const list = options.map((option) => `- ${option}`).join("\n");
  return { kind: "input", title: clipCardText(`${question}\n\n${list}`) };
}

export function createHarnessCards({
  cards,
  answers,
  opened,
}: {
  cards: Pick<CardStore, "open">;
  answers: Pick<CardAnswers, "turnEnded" | "askedAgain">;
  /** The node is parked now. */
  opened: (threadId: ThreadId) => void;
}): { onEvent(threadId: ThreadId, event: HarnessEvent): void } {
  return {
    onEvent(threadId, event) {
      if (event.type === "askRequested") {
        const { sessionId, turnId, askId, question } = event;
        const id = cards.open({
          threadId,
          sourceKey: `harness-ask:${sessionId}:${turnId}:${askId}`,
          content: { kind: "prompt", origin: "harness", prompt: promptOf(event) },
          purpose: { kind: "harnessAsk", sessionId, turnId, askId, question },
        });
        if (id !== undefined) opened(threadId);
      }
      if (event.type === "approvalRequested") {
        const { sessionId, turnId, call } = event;
        const id = cards.open({
          threadId,
          sourceKey: `harness-approval:${sessionId}:${turnId}:${call.id}`,
          content: {
            kind: "approval",
            callId: call.id,
            tool: call.name,
            reason: clipCardText(event.reason ?? "The agent needs your approval to run this call."),
            detail: call.argsSummary,
            grants: [],
          },
          purpose: { kind: "harnessApproval", sessionId, turnId, callId: call.id },
        });
        if (id !== undefined) opened(threadId);
        else answers.askedAgain(threadId, { sessionId, turnId, callId: call.id });
      }
      if (event.type === "turnEnded") answers.turnEnded(threadId, event);
    },
  };
}
