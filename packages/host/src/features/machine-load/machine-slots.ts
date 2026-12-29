/**
 * Slots for heavy commands, shared by every canopy host of this user on this machine. A slot is a
 * `proper-lockfile` lock on `slot-<n>`; one whose host died frees up after 10 s.
 *
 * - `part` takes one slot.
 * - `full` also takes the `full` lock, so only one runs at a time beside the `part` ones.
 * - `quiet` takes the `quiet` lock and then every slot. While it waits nobody else gets a slot, or
 *   a steady stream of small commands would keep it waiting forever.
 */
import { mkdir } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { check, lock } from "proper-lockfile";

/**
 * `part`: a few can run side by side. `full`: a whole test suite, which uses every core by itself.
 * `quiet`: a timing, which nothing else may disturb.
 */
export type Load = "part" | "full" | "quiet";

const STALE_MS = 10_000;
const LOCK_OPTIONS = { realpath: false, stale: STALE_MS, update: 3_000, retries: 0 } as const;
const CORES_PER_SLOT = 3;
const BYTES_PER_SLOT = 8 * 1024 ** 3;

type Unlock = () => Promise<void>;

/** What one `take` holds. */
export interface HeldSlots {
  readonly load: Load;
  /** Keeps one slot and gives the rest back. */
  toPart(): Promise<void>;
  release(): Promise<void>;
}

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
  private readonly slotNames: readonly string[];
  private readonly pollMs: number;

  constructor(private readonly options: MachineSlotsOptions) {
    const count = options.count ?? slotCount();
    this.slotNames = Array.from({ length: count }, (_, index) => `slot-${index + 1}`);
    this.pollMs = options.pollMs ?? 500;
  }

  /**
   * Waits for what `load` needs. Answers undefined when `signal` aborts or `maxWaitMs` passes, and
   * when the folder cannot be used: a broken limiter must not stop work.
   */
  async take({
    load = "part",
    signal,
    maxWaitMs,
  }: {
    load?: Load;
    signal?: AbortSignal | undefined;
    maxWaitMs: number;
  }): Promise<HeldSlots | undefined> {
    const deadline = Date.now() + maxWaitMs;
    /** Kept between tries, so a waiting `full` or `quiet` keeps its place. */
    const held = new Map<string, Unlock>();
    let isComplete = false;
    try {
      await mkdir(this.options.dir, { recursive: true });
      while (signal?.aborted !== true) {
        isComplete = await this.tryTake(load, held);
        if (isComplete) return this.heldSlots(load, held);
        if (Date.now() >= deadline) return undefined;
        // Spread out, so waiting nodes do not all try at the same moment.
        await sleep(this.pollMs * (0.5 + Math.random()), undefined, signal ? { signal } : {});
      }
    } catch {
      // Aborted while waiting, or the folder is not usable.
    } finally {
      if (!isComplete) await unlock(held, [...held.keys()]);
    }
    return undefined;
  }

  /** Adds the locks that are free now to `held`. Answers whether that is all `load` needs. */
  private async tryTake(load: Load, held: Map<string, Unlock>): Promise<boolean> {
    if (load !== "part" && !(await this.tryLock(load, held))) return false;
    if (load === "quiet") {
      for (const slot of this.slotNames) await this.tryLock(slot, held);
      return this.slotNames.every((slot) => held.has(slot));
    }
    const isQuiet = await check(this.path("quiet"), { realpath: false, stale: STALE_MS });
    if (isQuiet) return false;
    for (const slot of this.slotNames) if (await this.tryLock(slot, held)) return true;
    return false;
  }

  private async tryLock(name: string, held: Map<string, Unlock>): Promise<boolean> {
    if (held.has(name)) return true;
    try {
      const release = await lock(this.path(name), {
        ...LOCK_OPTIONS,
        // The machine slept and another host took the lock. The command keeps running.
        onCompromised: () => {},
      });
      held.set(name, release);
      return true;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ELOCKED") return false;
      throw error;
    }
  }

  private path(name: string): string {
    return join(this.options.dir, name);
  }

  private heldSlots(load: Load, held: Map<string, Unlock>): HeldSlots {
    const kept = this.slotNames.find((slot) => held.has(slot));
    return {
      load,
      toPart: () =>
        unlock(
          held,
          [...held.keys()].filter((name) => name !== kept),
        ),
      release: () => unlock(held, [...held.keys()]),
    };
  }
}

async function unlock(held: Map<string, Unlock>, names: readonly string[]): Promise<void> {
  const unlocks = names.map((name) => held.get(name));
  for (const name of names) held.delete(name);
  await Promise.all(unlocks.map((release) => release?.().catch(() => {})));
}
