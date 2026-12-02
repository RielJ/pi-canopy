/**
 * A message the user types while a call of the thread waits for approval sets that call aside: it
 * is blocked with `SET_ASIDE_TEXT` and its tool round ends, so the message reaches the model.
 * Without this the message waits for the card (`approval-gate.ts`).
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { approvalKey } from "@pi-canopy/shared/threads/approval";
import { ApprovalSignal } from "./approval-gate";
import type { ApprovalTracker } from "./approval-tracker";

/** Answer every call `threadId` has waiting as set aside. A call that stopped waiting is skipped. */
export async function setAsideApprovals(input: {
  readonly harness: Pick<Harness, "signal">;
  readonly approvals: Pick<ApprovalTracker, "approvals">;
  readonly threadId: string;
  readonly context: Context;
}): Promise<void> {
  const { harness, approvals, threadId, context } = input;
  await Promise.all(
    approvals
      .approvals(threadId)
      .map((each) =>
        harness.signal(
          each.task,
          ApprovalSignal,
          approvalKey(each),
          { approved: false, setAside: true },
          context,
        ),
      ),
  );
}
