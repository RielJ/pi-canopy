import type { ApprovalCard, DecisionCard } from "@pi-canopy/shared/contract/cards/cards";
import type { ThreadCardsMessage, TreePatchMessage } from "@pi-canopy/shared/contract/sync/sync";
import type { DecideApprovalRequest } from "@pi-canopy/shared/contract/threads/message-requests";
import { mockContractRoute, mockError } from "./mock-route";
import type { ThreadView } from "./thread-fixtures";

export type ApprovalCall = DecideApprovalRequest & { threadId: string };

function approvalsOf(cards: readonly DecisionCard[]): ApprovalCard[] {
  return cards.filter((card) => card.kind === "approval");
}

/**
 * The patch with each node's waiting approvals as graph badges (`{ id, tool, reason }`), derived
 * from the approval cards in the thread views, as the server's graph carries them. The cards
 * themselves reach the client on `thread.cards`.
 */
export function withApprovals(
  patch: TreePatchMessage,
  views: Readonly<Record<string, ThreadView>>,
): TreePatchMessage {
  return {
    ...patch,
    upsertNodes: patch.upsertNodes.map((node) => {
      const waiting = approvalsOf(views[node.id]?.cards ?? []);
      return waiting.length === 0
        ? node
        : {
            ...node,
            approvals: waiting.map(({ id, tool, reason }) => ({ id, tool, reason })),
          };
    }),
  };
}

/**
 * `POST /threads/:id/approvals`: the answered call stops waiting (its card leaves the thread's
 * view and a `thread.cards` removes it) and the thread's graph is resent. A call that no longer
 * waits is a 409, as on the server.
 */
export function approvalHandlers({
  calls,
  views,
  wait,
  pushCards,
  onDecided,
}: {
  /** Every valid request, in order. */
  calls: ApprovalCall[];
  /** The thread views; an approval card in one is a call waiting for approval. */
  views: Record<string, ThreadView>;
  wait: () => Promise<void>;
  /** Sends a `thread.cards` to the thread's subscribers. */
  pushCards: (message: ThreadCardsMessage) => void;
  /** Runs after a call stops waiting, with its thread id. */
  onDecided: (threadId: string) => void;
}) {
  return [
    mockContractRoute("decideApproval", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      calls.push({ ...body, threadId });
      const view = views[threadId];
      const card = approvalsOf(view?.cards ?? []).find((approval) => approval.id === body.cardId);
      if (view === undefined || card === undefined) {
        return mockError({ status: 409, code: "conflict", message: "Nothing waits for approval" });
      }
      views[threadId] = { ...view, cards: view.cards.filter((open) => open.key !== card.key) };
      pushCards({ type: "thread.cards", id: threadId, upsert: [], remove: [card.key] });
      onDecided(threadId);
      return { ok: true };
    }),
  ];
}
