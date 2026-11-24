/**
 * The pending-plan store (W12): reads every plan once through `canopy.planIndex`, keeps them in
 * memory, and writes through Durable. Every write goes through this store, so the cache stays
 * current; `subscribe` hears the thread whose plans changed.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import { type Plan, PlanSchema } from "@pi-canopy/shared/threads/plan";
import { PlanDocs, PlanIndex } from "./plan-docs";

export type PlanStore = {
  /** Resolves once every stored plan is loaded. */
  ready(): Promise<void>;
  get(id: string): Plan | undefined;
  /** The plans of `threadId`, oldest first. */
  list(threadId: string): readonly Plan[];
  /** Every plan, oldest first. */
  all(): readonly Plan[];
  /** Writes `plan` unless a plan with its id exists; returns the stored plan (replay-safe). */
  create(plan: Plan): Promise<Plan>;
  /**
   * Replaces a stored plan. Call it inside `exclusive`. `within` runs in the same commit, e.g. the
   * driver's wave count at Launch (FR-I7).
   */
  put(plan: Plan, within?: (tx: Tx) => Promise<void>): Promise<Plan>;
  /** Runs `run` after every earlier `exclusive` run: a read-check-write never interleaves. */
  exclusive<R>(run: () => Promise<R>): Promise<R>;
  /** Hears the `threadId` of every changed plan. Returns the unsubscribe. */
  subscribe(listener: (threadId: string) => void): () => void;
};

export function createPlanStore({
  harness,
  context,
}: {
  harness: Harness;
  context: Context;
}): PlanStore {
  const plans = new Map<string, Plan>();
  const listeners = new Set<(threadId: string) => void>();
  let loaded: Promise<void> | undefined;

  async function load(): Promise<void> {
    const index = await harness.snapshot(PlanIndex, context);
    for (const id of index?.planIds ?? []) {
      const stored = await harness.snapshot(PlanDocs, id, context);
      if (stored !== undefined) plans.set(id, PlanSchema.parse(stored.plan));
    }
  }

  function ready(): Promise<void> {
    loaded ??= load();
    return loaded;
  }

  let queue: Promise<unknown> = Promise.resolve();
  function exclusive<R>(run: () => Promise<R>): Promise<R> {
    const next = queue.then(async () => {
      await ready();
      return run();
    });
    queue = next.catch(() => undefined);
    return next;
  }

  async function write(plan: Plan, within?: (tx: Tx) => Promise<void>): Promise<Plan> {
    const checked = PlanSchema.parse(plan);
    const isNew = !plans.has(checked.id);
    await harness.commit(async (tx) => {
      const doc = await tx.doc(PlanDocs, checked.id, { plan: checked });
      doc.plan = checked;
      if (isNew) {
        const index = await tx.doc(PlanIndex);
        if (!index.planIds.includes(checked.id)) index.planIds.push(checked.id);
      }
      await within?.(tx);
    }, context);
    plans.set(checked.id, checked);
    for (const listener of listeners) listener(checked.threadId);
    return checked;
  }

  return {
    ready,
    get: (id) => plans.get(id),
    list: (threadId) => [...plans.values()].filter((plan) => plan.threadId === threadId),
    all: () => [...plans.values()],
    create: (plan) => exclusive(async () => plans.get(plan.id) ?? write(plan)),
    put: write,
    exclusive,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
