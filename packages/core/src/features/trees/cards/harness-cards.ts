/**
 * The asks and approvals a node's harness raised, as cards. The harness holds the call until the
 * answer comes, so its turn's end withdraws the ones still open: nothing waits for them any more.
 * A read the project already allows gets no card: it is approved at once.
 */
import { CARD_MAX_OPTIONS, CARD_TEXT_MAX, type CardPrompt } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import type { HarnessEvent } from "@/features/harness/port/events";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeSessions } from "../sessions/node-sessions";
import type { CardAnswers } from "./answer-card";
import type { CardStore, HeldCall, StoredCard } from "./card-store";
import { clipCardText } from "./card-text";

/** The folders outside the worktree that the project at `repoPath` lets its agents read. */
export interface AllowedReads {
  /** Whether every one of `folders` is allowed. */
  covers(repoPath: string, folders: readonly string[]): boolean;
  /** Allows them from now on. False when the project is gone or its list is full. */
  allow(repoPath: string, folders: readonly string[]): boolean;
}

export const NO_ALLOWED_READS: AllowedReads = { covers: () => false, allow: () => false };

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
  records,
  sessions,
  allowedReads,
  log,
}: {
  cards: Pick<CardStore, "open" | "ofCall" | "offerReadFolders">;
  answers: Pick<CardAnswers, "answer" | "turnEnded" | "askedAgain">;
  /** The node is parked now. */
  opened: (threadId: ThreadId) => void;
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  sessions: Pick<NodeSessions, "answerHeld">;
  allowedReads: Pick<AllowedReads, "covers">;
  log: Logger;
}): { onEvent(threadId: ThreadId, event: HarnessEvent): void } {
  const isAllowed = (threadId: ThreadId, folders: readonly string[] | undefined): boolean => {
    const thread = records.getThread(threadId);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    return (
      tree !== undefined && folders !== undefined && allowedReads.covers(tree.repo.path, folders)
    );
  };
  /** Lets the call run without the user. An open card from before a restart gets the answer too. */
  async function approve(
    threadId: ThreadId,
    { sessionId, callId }: HeldCall,
    asked: StoredCard | undefined,
  ): Promise<void> {
    try {
      if (asked?.state.kind === "open") {
        await answers.answer({
          cardId: asked.card.id,
          answer: { kind: "approval", approve: true },
        });
        return;
      }
      const held = { kind: "approval", callId, decision: { kind: "approve" } } as const;
      await sessions.answerHeld({ threadId, sessionId, held });
    } catch (err) {
      log.warn({ err, threadId, callId }, "an allowed read was not approved");
    }
  }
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
        const { sessionId, turnId, call, readFolders } = event;
        const held: HeldCall = { sessionId, turnId, callId: call.id };
        // pi asks again after a server restart. The user's answer to the first ask counts.
        const asked = cards.ofCall(threadId, held);
        if (asked?.state.kind === "answered") {
          answers.askedAgain(threadId, held);
          return;
        }
        if (isAllowed(threadId, readFolders)) {
          void approve(threadId, held, asked);
          return;
        }
        if (asked?.card.kind === "approval") {
          // The server that opened the card may not have known the folders.
          if (asked.card.readFolders === undefined && readFolders !== undefined) {
            cards.offerReadFolders(asked.card.id, readFolders);
          }
          return;
        }
        const id = cards.open({
          threadId,
          sourceKey: `harness-approval:${sessionId}:${turnId}:${call.id}`,
          content: {
            kind: "approval",
            callId: call.id,
            tool: call.name,
            reason: clipCardText(event.reason ?? "The agent needs your approval to run this call."),
            detail: call.argsSummary,
            ...(readFolders === undefined ? {} : { readFolders: [...readFolders] }),
            grants: [],
          },
          purpose: { kind: "harnessApproval", ...held },
        });
        if (id !== undefined) opened(threadId);
      }
      if (event.type === "turnEnded") answers.turnEnded(threadId, event);
    },
  };
}
