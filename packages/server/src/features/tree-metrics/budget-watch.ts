/**
 * Tree workflow K10: keeps each feature root's `budget.spentUsd` current and pauses the tree at its
 * budget.
 *
 * A change to any thread of a tree with a budget schedules one check of that tree, after
 * `debounceMs`, so a busy tree is read once per quiet spell, not once per change. A check sums the
 * members' `pi.usage` ledgers ({@link treeSpend}). It writes the root only when the spend moved by
 * {@link SPEND_STEP_USD} or the paused state flips: reaching the budget sets `overAt` and appends
 * one `budget_reached` notice to the root; a budget raised above the spend clears `overAt`. The
 * pause itself is read by the automatic starters through `budgetPausedOf`. Nothing here stops a
 * running turn.
 */
import type { CanopyNoticeData } from "@pi-canopy/shared/threads/transcript-entries";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { money, SPEND_STEP_USD, type TreeBudget } from "@pi-canopy/shared/tree-metrics/tree-budget";
import type { Logger } from "pino";
import { isFeatureRoot } from "@/features/feature-roots/is-feature-root";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { type ConversationSpend, treeSpend } from "./tree-spend";

export type BudgetWatch = {
  /** Checks every tree with a budget now, then on changes. */
  start(): Promise<void>;
  stop(): void;
  /** Checks one tree now (tests, and after the budget changes). */
  check(rootId: string): Promise<void>;
  /**
   * Sets a feature root's budget. A budget above the stored spend lifts the pause; one at or below
   * it pauses the tree (no second ping). Undefined when `rootId` is not a live feature root.
   */
  setBudget(rootId: string, usd: number): Promise<TreeBudget | undefined>;
  /** Resolves once the checks scheduled so far have finished (tests). */
  idle(): Promise<void>;
};

export const BUDGET_CHECK_DEBOUNCE_MS = 5_000;

export function budgetReachedText(budgetUsd: number, spentUsd: number): string {
  return (
    `This tree spent ${money(spentUsd)} of its ${money(budgetUsd)} budget. Running turns finish, ` +
    "but nothing new starts on its own: no build starts, wakes, reopen feedback or roll-ups. " +
    "Raise the budget on the feature bar to continue. Your own messages still send."
  );
}

export function watchBudgets(input: {
  readonly projection: Pick<ThreadProjection, "ready" | "thread" | "threads" | "subscribe">;
  readonly spend: ConversationSpend;
  /** Changes fields of the root's `canopy.threads` row in one commit. */
  readonly updateThread: (threadId: string, patch: (row: ThreadDoc) => void) => Promise<void>;
  readonly notice: (threadId: string, data: CanopyNoticeData) => Promise<void>;
  readonly log: Pick<Logger, "warn">;
  readonly now?: () => number;
  readonly debounceMs?: number;
}): BudgetWatch {
  const { projection, spend, updateThread, notice, log } = input;
  const now = input.now ?? Date.now;
  const debounceMs = input.debounceMs ?? BUDGET_CHECK_DEBOUNCE_MS;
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
    const over = spent >= budget.usd;
    const wasOver = budget.overAt !== undefined;
    if (Math.abs(spent - budget.spentUsd) < SPEND_STEP_USD && over === wasOver) return;
    await updateThread(rootId, (row) => {
      if (row.budget === undefined) return;
      row.budget.spentUsd = spent;
      if (over) row.budget.overAt ??= now();
      else delete row.budget.overAt;
    });
    if (over && !wasOver) {
      await notice(rootId, {
        cause: "budget_reached",
        text: budgetReachedText(budget.usd, spent),
        budgetUsd: budget.usd,
        spentUsd: spent,
      });
    }
  }

  function check(rootId: string): Promise<void> {
    const previous = running.get(rootId) ?? Promise.resolve();
    const next = previous
      .then(() => checkOnce(rootId))
      .catch((err: unknown) => log.warn({ err, rootId }, "budget check failed"));
    running.set(rootId, next);
    void next.finally(() => {
      if (running.get(rootId) === next) running.delete(rootId);
    });
    return next;
  }

  async function setBudget(rootId: string, usd: number): Promise<TreeBudget | undefined> {
    const root = projection.thread(rootId);
    if (root === undefined || root.doc.deletedAt !== undefined || !isFeatureRoot(root.doc)) {
      return undefined;
    }
    let written: TreeBudget | undefined;
    // Serialized with this root's checks, so a check cannot write over the new cap.
    const previous = running.get(rootId) ?? Promise.resolve();
    const next = previous.then(() =>
      updateThread(rootId, (row) => {
        const budget: TreeBudget = { ...row.budget, spentUsd: row.budget?.spentUsd ?? 0, usd };
        if (budget.spentUsd < usd) delete budget.overAt;
        else budget.overAt ??= now();
        row.budget = budget;
        written = { ...budget };
      }),
    );
    running.set(
      rootId,
      next.catch(() => undefined),
    );
    await next;
    // The stored spend can be up to one step behind: check the real spend soon.
    schedule(rootId);
    return written;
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
    setBudget,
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
