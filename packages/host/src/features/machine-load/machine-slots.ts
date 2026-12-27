/**
 * Slots for heavy commands, shared by every canopy host of this user on this machine. A slot is a
 * `proper-lockfile` lock on `slot-<n>`; one whose host died frees up after 10 s.
 */
import { mkdir } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { lock } from "proper-lockfile";

const LOCK_OPTIONS = { realpath: false, stale: 10_000, update: 3_000, retries: 0 } as const;
const CORES_PER_SLOT = 3;
const BYTES_PER_SLOT = 8 * 1024 ** 3;

export type ReleaseSlot = () => Promise<void>;

/** One slot per 3 cores and per 8 GB of memory, whichever gives fewer, and at least one. */
export function slotCount(cores = availableParallelism(), memory = totalmem()): number {
  return Math.max(
    1,
    Math.min(Math.floor(cores / CORES_PER_SLOT), Math.floor(memory / BYTES_PER_SLOT)),
  );
}

export interface MachineSlotsOptions {
  dir: string;
  count?: number;
  pollMs?: number;
}

export class MachineSlots {
  private readonly count: number;
  private readonly pollMs: number;

  constructor(private readonly options: MachineSlotsOptions) {
    this.count = options.count ?? slotCount();
    this.pollMs = options.pollMs ?? 500;
  }

  /**
   * Waits for a free slot. Answers undefined when `signal` aborts or `maxWaitMs` passes, and when
   * the folder cannot be used: a broken limiter must not stop work.
   */
  async take({
    signal,
    maxWaitMs,
  }: {
    signal?: AbortSignal | undefined;
    maxWaitMs: number;
  }): Promise<ReleaseSlot | undefined> {
    const deadline = Date.now() + maxWaitMs;
    try {
      await mkdir(this.options.dir, { recursive: true });
      while (signal?.aborted !== true) {
        const release = await this.tryTake();
        if (release !== undefined) return release;
        if (Date.now() >= deadline) return undefined;
        // Spread out, so waiting nodes do not all try at the same moment.
        await sleep(this.pollMs * (0.5 + Math.random()), undefined, signal ? { signal } : {});
      }
    } catch {
      // Aborted while waiting, or the folder is not usable.
    }
    return undefined;
  }

  private async tryTake(): Promise<ReleaseSlot | undefined> {
    for (let slot = 1; slot <= this.count; slot += 1) {
      try {
        const release = await lock(join(this.options.dir, `slot-${slot}`), {
          ...LOCK_OPTIONS,
          // The machine slept and another host took the slot. The command keeps running.
          onCompromised: () => {},
        });
        return () => release().catch(() => {});
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ELOCKED")) throw error;
      }
    }
    return undefined;
  }
}
