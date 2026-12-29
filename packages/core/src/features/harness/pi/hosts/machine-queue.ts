/** Core's place in the queue that pi hosts use for their nodes' heavy commands. */
import { MachineSlots } from "@pi-canopy/host/machine-load/machine-slots";
import { defaultAgentDir } from "@pi-canopy/host/protocol/release";
import { join } from "node:path";
import type { TakeSlot } from "@/features/trees/landing/landing-checks";

/** As long as a node waits. After it the command runs: a stuck holder must not stop the others. */
const MAX_WAIT_MS = 60 * 60_000;

/** `dir` is the folder the hosts lock in (`host/src/features/sessions/session-registry.ts`). */
export function createMachineQueue({
  dir = join(defaultAgentDir(), "state", "canopy-slots"),
}: { dir?: string } = {}): TakeSlot {
  const slots = new MachineSlots({ dir });
  return async ({ load, signal }) => {
    const held = await slots.take({ load, signal, maxWaitMs: MAX_WAIT_MS });
    return async () => held?.release();
  };
}
