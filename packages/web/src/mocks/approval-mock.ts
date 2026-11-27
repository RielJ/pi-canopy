import type { DecideApprovalRequest } from "@pi-canopy/shared/api/endpoints";
import type { GraphPatchMessage } from "@pi-canopy/shared/sync/messages";
import type { PendingApproval } from "@pi-canopy/shared/threads/approval";
import { mockError, mockRoute } from "./mock-route";

export type ApprovalCall = DecideApprovalRequest & { threadId: string };

/** The patch with each node's waiting approvals, as the server's graph carries them. */
export function withApprovals(
  patch: GraphPatchMessage,
  approvals: ReadonlyMap<string, readonly PendingApproval[]>,
): GraphPatchMessage {
  if (approvals.size === 0 || patch.upsertNodes === undefined) return patch;
  return {
    ...patch,
    upsertNodes: patch.upsertNodes.map((node) => {
      const waiting = approvals.get(node.id) ?? [];
      return waiting.length === 0 ? node : { ...node, approvals: [...waiting] };
    }),
  };
}

/**
 * `POST /threads/:id/approvals`: the answered call stops waiting and the thread's graph is resent.
 * A call that no longer waits is a 409, as on the server.
 */
export function approvalHandlers({
  calls,
  approvals,
  wait,
  onDecided,
}: {
  /** Every valid request, in order. */
  calls: ApprovalCall[];
  /** Calls waiting for approval, by thread id. */
  approvals: Map<string, PendingApproval[]>;
  wait: () => Promise<void>;
  /** Runs after a call stops waiting, with its thread id. */
  onDecided: (threadId: string) => void;
}) {
  return [
    mockRoute("decideApproval", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      calls.push({ ...body, threadId });
      const waiting = approvals.get(threadId) ?? [];
      if (!waiting.some((approval) => approval.taskId === body.taskId)) {
        return mockError({ status: 409, code: "conflict", message: "Nothing waits for approval" });
      }
      const left = waiting.filter((approval) => approval.taskId !== body.taskId);
      if (left.length === 0) approvals.delete(threadId);
      else approvals.set(threadId, left);
      onDecided(threadId);
      return { ok: true };
    }),
  ];
}
