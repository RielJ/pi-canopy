import type { AnswerAskRequest } from "@pi-canopy/shared/contract/threads/message-requests";
import type { OpenAskView } from "@pi-canopy/shared/contract/canopy-tools/messaging";
import type { TreePatchMessage } from "@pi-canopy/shared/contract/sync/sync";
import { mockContractRoute, mockError } from "./mock-route";

export type AskAnswerCall = AnswerAskRequest & { threadId: string };

/** The patch with each node's open ask between nodes, as the server's graph carries it (C5b). */
export function withAsks(
  patch: TreePatchMessage,
  asks: ReadonlyMap<string, OpenAskView>,
): TreePatchMessage {
  if (asks.size === 0) return patch;
  return {
    ...patch,
    upsertNodes: patch.upsertNodes.map((node) => {
      const ask = asks.get(node.id);
      return ask === undefined
        ? node
        : { ...node, ask: { askId: ask.askId, question: ask.question, toTitle: ask.toTitle } };
    }),
  };
}

/**
 * `POST /threads/:id/ask-answer`: the answered ask closes and the thread's graph is resent. An ask
 * that is no longer open is a 409, as on the server.
 */
export function askHandlers({
  calls,
  asks,
  wait,
  onAnswered,
}: {
  /** Every valid request, in order. */
  calls: AskAnswerCall[];
  /** The open ask of each parked thread, by thread id. */
  asks: Map<string, OpenAskView>;
  wait: () => Promise<void>;
  /** Runs after an ask closes, with the asking thread's id. */
  onAnswered: (threadId: string) => void;
}) {
  return [
    mockContractRoute("answerAsk", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      calls.push({ ...body, threadId });
      if (asks.get(threadId)?.askId !== body.askId) {
        return mockError({ status: 409, code: "conflict", message: "That ask is no longer open" });
      }
      asks.delete(threadId);
      onAnswered(threadId);
      return { ok: true };
    }),
  ];
}
