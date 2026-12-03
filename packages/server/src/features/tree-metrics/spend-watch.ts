/**
 * Tree workflow K10: keeps each feature root's `budget.spentUsd` current. Spend is only tracked:
 * nothing pauses, caps or pings when a tree passes its launch estimate.
 *
 * A change to any thread of a tracked tree schedules one check of that tree, after `debounceMs`,
 * so a busy tree is read once per quiet spell, not once per change. A check sums the members'
 * `pi.usage` ledgers ({@link treeSpend}) and writes the root only when the spend moved by
 * {@link SPEND_STEP_USD}.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { SPEND_STEP_USD } from "@pi-canopy/shared/tree-metrics/tree-budget";
import type { Logger } from "pino";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { type ConversationSpend, treeSpend } from "./tree-spend";

export type SpendWatch = {
  /** Checks every tracked tree now, then on changes. */
  start(): Promise<void>;
  stop(): void;
  /** Checks one tree now (tests). */
  check(rootId: string): Promise<void>;
  /** Resolves once the checks scheduled so far have finished (tests). */
  idle(): Promise<void>;
};

export const SPEND_CHECK_DEBOUNCE_MS = 5_000;

export function watchSpend(input: {
  readonly projection: Pick<ThreadProjection, "ready" | "thread" | "threads" | "subscribe">;
  readonly spend: ConversationSpend;
  /** Changes fields of the root's `canopy.threads` row in one commit. */
  readonly updateThread: (threadId: string, patch: (row: ThreadDoc) => void) => Promise<void>;
  readonly log: Pick<Logger, "warn">;
  readonly debounceMs?: number;
}): SpendWatch {
  const { projection, spend, updateThread, log } = input;
  const debounceMs = input.debounceMs ?? SPEND_CHECK_DEBOUNCE_MS;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** One check per root at a time; a check asked for while one runs queues one more. */
  const running = new Map<string, Promise<void>>();
  let unsubscribe: (() => void) | undefined;
  let stopped = false;

  async function checkOnce(rootId: string): Promise<void> {
    const root = projection.thread(rootId);
    const budget = root?.doc.budget;
    if (root === undefined || budget === undefined || root.doc.deletedAt !== undefined) return;
    const members = projection.threads().filter((thread) => thread.doc.rootId === rootId);
    const spent = Math.round((await treeSpend(members, spend)) * 100) / 100;
    if (Math.abs(spent - budget.spentUsd) < SPEND_STEP_USD) return;
    await updateThread(rootId, (row) => {
      if (row.budget !== undefined) row.budget.spentUsd = spent;
    });
  }

  function check(rootId: string): Promise<void> {
    const previous = running.get(rootId) ?? Promise.resolve();
    const next = previous
      .then(() => checkOnce(rootId))
      .catch((err: unknown) => log.warn({ err, rootId }, "spend check failed"));
    running.set(rootId, next);
    void next.finally(() => {
      if (running.get(rootId) === next) running.delete(rootId);
    });
    return next;
  }

  function schedule(rootId: string): void {
    if (stopped || timers.has(rootId)) return;
    timers.set(
      rootId,
      setTimeout(() => {
        timers.delete(rootId);
        void check(rootId);
      }, debounceMs),
    );
  }

  return {
    async start() {
      await projection.ready();
      if (stopped) return;
      unsubscribe = projection.subscribe((event) => {
        const rootId = projection.thread(event.threadId)?.doc.rootId;
        if (rootId === undefined) return;
        if (projection.thread(rootId)?.doc.budget !== undefined) schedule(rootId);
      });
      const roots = projection.threads().filter((thread) => thread.doc.budget !== undefined);
      await Promise.all(roots.map((root) => check(root.id)));
    },
    stop() {
      stopped = true;
      unsubscribe?.();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
    check,
    async idle() {
      await Promise.all(running.values());
    },
  };
}
