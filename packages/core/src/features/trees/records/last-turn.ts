/**
 * A node's last turn: who it was for and how it ended. It is on record, so Your turn shows the same
 * after a restart. A new turn replaces it, which is also what a message from the user starts.
 */
import { z } from "zod";
import type { HarnessEvent } from "@/features/harness/port/events";

export const LastTurnSchema = z.object({
  /** `node`: only canopy's own messages reached the turn, so its answer is not for the user. */
  by: z.enum(["user", "node"]),
  state: z.discriminatedUnion("kind", [
    /** No message reached it yet. */
    z.object({ kind: z.literal("started") }),
    z.object({ kind: z.literal("running") }),
    z.object({ kind: z.literal("completed"), endedAt: z.number() }),
    z.object({ kind: z.literal("aborted") }),
    z.object({
      kind: z.literal("failed"),
      message: z.string(),
      /** Nobody stopped the turn and the model did not fail (`TurnCut`). */
      cut: z.enum(["limit", "process"]).optional(),
    }),
  ]),
});
export type LastTurn = z.infer<typeof LastTurnSchema>;

/**
 * Pure: the last turn after one more event; the same object when the event does not change it. A
 * turn no message starts (a retry, a wake after background work) is for whom the one before was.
 */
export function lastTurnAfter(
  current: LastTurn | null,
  event: HarnessEvent,
  { isFromUser, now }: { isFromUser: (requestId: string) => boolean; now: () => number },
): LastTurn | null {
  switch (event.type) {
    case "turnStarted":
      return { by: current?.by ?? "user", state: { kind: "started" } };
    case "userMessage": {
      if (isFromUser(event.requestId)) return { by: "user", state: { kind: "running" } };
      // Into an open turn it is a steer: the turn stays for whom it was.
      const by = current?.state.kind === "running" ? current.by : "node";
      return { by, state: { kind: "running" } };
    }
    case "turnEnded":
      return {
        by: current?.by ?? "user",
        state:
          event.outcome.kind === "completed"
            ? { kind: "completed", endedAt: now() }
            : event.outcome,
      };
    default:
      return current;
  }
}
