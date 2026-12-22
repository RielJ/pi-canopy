/** The tool calls of one session that wait for the user's approval. */
import type { ApprovalDecision } from "../../port/capabilities";

export class HeldApprovals {
  private readonly held = new Map<string, (decision: ApprovalDecision) => void>();

  /** Waits for the decision on a call. A host that stops waiting (`signal`) denies it. */
  hold(callId: string, signal: AbortSignal): Promise<ApprovalDecision> {
    return new Promise((resolve) => {
      const settle = (decision: ApprovalDecision) => {
        signal.removeEventListener("abort", expire);
        this.held.delete(callId);
        resolve(decision);
      };
      const expire = () => settle({ kind: "deny", reason: "The approval was not answered." });
      this.held.set(callId, settle);
      if (signal.aborted) expire();
      else signal.addEventListener("abort", expire, { once: true });
    });
  }

  /** False when no call with this id waits. */
  resolve(callId: string, decision: ApprovalDecision): boolean {
    const settle = this.held.get(callId);
    settle?.(decision);
    return settle !== undefined;
  }

  denyAll(reason: string): void {
    // Deleting from a Map while iterating it is safe.
    for (const settle of this.held.values()) settle({ kind: "deny", reason });
  }
}
