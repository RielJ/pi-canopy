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
    /** No message reached it yet. Without `startedAt` it is from before canopy resumed cut turns. */
    z.object({ kind: z.literal("started"), startedAt: z.number().optional() }),
    z.object({ kind: z.literal("running"), startedAt: z.number().optional() }),
    z.object({ kind: z.literal("completed"), endedAt: z.number() }),
    z.object({ kind: z.literal("aborted") }),
    z.object({
      kind: z.literal("failed"),
      message: z.string(),
      /** Nobody stopped the turn and the model did not fail (`TurnCut`). */
      cut: z.enum(["limit", "process"]).optional(),
    }),
  ]),
  /**
   * How often canopy let this turn go on after its process stopped, and whether it finished a tool
   * call since the last time. A message from the user, and an end of its own, start it over.
   */
  resumes: z.object({ count: z.number(), progressed: z.boolean() }).optional(),
});
export type LastTurn = z.infer<typeof LastTurnSchema>;

/**
 * Pure: the last turn after one more event; the same object when the event does not change it. A
 * turn no message starts (a retry, a wake after background work) is for whom the one before was.
 */
export function lastTurnAfter(
  current: LastTurn | null,
  event: HarnessEvent,
  {
    isFromUser,
    isResume,
    now,
  }: {
    isFromUser: (requestId: string) => boolean;
    isResume: (requestId: string) => boolean;
    now: () => number;
  },
): LastTurn | null {
  const resumes = current?.resumes === undefined ? {} : { resumes: current.resumes };
  switch (event.type) {
    case "turnStarted":
      return {
        by: current?.by ?? "user",
        state: { kind: "started", startedAt: now() },
        ...resumes,
      };
    case "userMessage": {
      const state = { kind: "running", startedAt: now() } as const;
      if (isFromUser(event.requestId)) return { by: "user", state };
      // Into an open turn it is a steer: the turn stays for whom it was. So does a resumed one.
      const isSameTurn = current?.state.kind === "running" || isResume(event.requestId);
      return { by: isSameTurn ? (current?.by ?? "node") : "node", state, ...resumes };
    }
    case "toolCallEnded":
      return current?.resumes?.progressed === false && event.call.status === "done"
        ? { ...current, resumes: { ...current.resumes, progressed: true } }
        : current;
    case "turnEnded":
      return {
        ...(event.outcome.kind === "failed" && event.outcome.cut === "process" ? resumes : {}),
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
