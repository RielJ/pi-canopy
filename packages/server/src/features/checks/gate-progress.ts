/**
 * Where each node's gate is right now (tree workflow K4, U3): queued or checking. Held in memory
 * only: a restart ends every gate, and the node's run with it. The runs feature reads it into
 * `ThreadRuntime.gate` for the Checking and Checks-queued statuses.
 */
import type { GateProgress } from "./gate";

export type GateProgressTracker = {
  /** The progress reporter for `threadId`'s gate; `null` clears it. */
  reporter(threadId: string): (state: GateProgress | null) => void;
  get(threadId: string): GateProgress | null;
};

export function createGateProgressTracker(
  changed: (threadId: string) => void = () => {},
): GateProgressTracker {
  const states = new Map<string, GateProgress>();
  return {
    reporter: (threadId) => (state) => {
      if (state === null) states.delete(threadId);
      else states.set(threadId, state);
      changed(threadId);
    },
    get: (threadId) => states.get(threadId) ?? null,
  };
}
