/** The tool calls of one session that wait for the user's approval. */
import type { ApprovalDecision } from "../../port/capabilities";
import type { HarnessEvent } from "../../port/events";

type ApprovalEvent = Extract<HarnessEvent, { type: "approvalRequested" }>;

export class HeldApprovals {
  private readonly held = new Map<
    string,
    { readonly event: ApprovalEvent; readonly settle: (decision: ApprovalDecision) => void }
  >();

  /** The events of the calls that wait. */
  waiting(): ApprovalEvent[] {
    return [...this.held.values()].map(({ event }) => event);
  }

  has(callId: string): boolean {
    return this.held.has(callId);
  }

  /** Waits for the decision on a call. A host that stops waiting (`signal`) denies it. */
  hold(event: ApprovalEvent, signal: AbortSignal): Promise<ApprovalDecision> {
    const callId = event.call.id;
    return new Promise((resolve) => {
      const settle = (decision: ApprovalDecision) => {
        signal.removeEventListener("abort", expire);
        this.held.delete(callId);
        resolve(decision);
      };
      const expire = () => settle({ kind: "deny", reason: "The approval was not answered." });
      this.held.set(callId, { event, settle });
      if (signal.aborted) expire();
      else signal.addEventListener("abort", expire, { once: true });
    });
  }

  /** False when no call with this id waits. */
  resolve(callId: string, decision: ApprovalDecision): boolean {
    const call = this.held.get(callId);
    call?.settle(decision);
    return call !== undefined;
  }

  denyAll(reason: string): void {
    // Deleting from a Map while iterating it is safe.
    for (const { settle } of this.held.values()) settle({ kind: "deny", reason });
  }
}
