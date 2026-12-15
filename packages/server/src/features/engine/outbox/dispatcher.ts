/**
 * Delivers `outbox` rows to node sessions after the transaction that wrote them commits. Rows for
 * one node go out one at a time in id order; a row that fails holds back the node's later rows
 * until a retry sends it or the dispatcher gives up on it. Nodes do not wait on each other.
 *
 * Delivery is at least once: a row is marked `sent` only after `NodeEngine.deliver` resolved, and
 * `deliver` is idempotent on `requestId`, so sending a row again whose first send did land changes
 * nothing.
 */
import type { NodeEngine } from "@/features/engine/ports/node-engine";
import type { Store } from "@/features/store/open-store";
import type { Outbox, OutboxRow } from "./outbox";

export interface OutboxDispatcher {
  /** Sends every pending row that is not waiting for a retry. Resolves when the pass finished. */
  drain(): Promise<void>;
  /** Like `drain`, but rows waiting for a retry go now too. */
  retryNow(): Promise<void>;
  /** Stops reacting to new rows and cancels retry timers. A pass in flight still finishes. */
  stop(): void;
}

export interface DispatcherOptions {
  readonly store: Store;
  readonly outbox: Outbox;
  readonly engine: NodeEngine;
  /** Give up on a row after this many failed sends. */
  readonly maxAttempts?: number;
  /** Wait before retrying a row that failed `attempts` times. */
  readonly retryDelayMs?: (attempts: number) => number;
  /** A row the dispatcher gave up on: it stays in the table as `failed`. */
  readonly onGiveUp?: (row: OutboxRow, error: string) => void;
  /** A pass the dispatcher started itself failed (e.g. the database closed). */
  readonly onError: (error: unknown) => void;
  readonly now?: () => number;
}

const MAX_ATTEMPTS = 8;
const retryDelay = (attempts: number) => Math.min(30_000, 250 * 2 ** attempts);

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createOutboxDispatcher(options: DispatcherOptions): OutboxDispatcher {
  const { store, outbox, engine, now = Date.now } = options;
  const maxAttempts = options.maxAttempts ?? MAX_ATTEMPTS;
  const delayFor = options.retryDelayMs ?? retryDelay;
  const { onError } = options;
  /** Row id → when it may be sent again. */
  const retryAt = new Map<number, number>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let stopped = false;
  let running: Promise<void> | undefined;
  let again = false;

  async function sendNode(rows: readonly OutboxRow[]): Promise<void> {
    for (const row of rows) {
      const waitUntil = retryAt.get(row.id);
      if (waitUntil !== undefined && waitUntil > now()) return;
      try {
        await engine.deliver(row.delivery);
      } catch (error) {
        const text = errorText(error);
        const attempts = row.attempts + 1;
        const gone = (await engine.state(row.delivery.nodeId).catch(() => "closed")) === undefined;
        if (gone || attempts >= maxAttempts) {
          retryAt.delete(row.id);
          outbox.recordFailure(row.id, text, { final: true });
          options.onGiveUp?.(row, text);
          continue;
        }
        outbox.recordFailure(row.id, text, { final: false });
        const delay = delayFor(attempts);
        retryAt.set(row.id, now() + delay);
        schedule(delay);
        return;
      }
      retryAt.delete(row.id);
      outbox.markSent(row.id);
    }
  }

  async function pass(): Promise<void> {
    const byNode = new Map<string, OutboxRow[]>();
    for (const row of outbox.pending()) {
      const rows = byNode.get(row.delivery.nodeId);
      if (rows === undefined) byNode.set(row.delivery.nodeId, [row]);
      else rows.push(row);
    }
    await Promise.all([...byNode.values()].map(sendNode));
  }

  function drain(): Promise<void> {
    if (running !== undefined) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          if (stopped) return;
          await pass();
        } while (again);
      } finally {
        running = undefined;
      }
    })();
    return running;
  }

  function schedule(delayMs: number): void {
    if (stopped) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      drain().catch(onError);
    }, delayMs);
    timers.add(timer);
  }

  const unsubscribe = store.subscribe((changes) => {
    if (changes.some((change) => change.table === "outbox" && change.op === "insert")) {
      drain().catch(onError);
    }
  });

  return {
    drain,
    retryNow() {
      retryAt.clear();
      return drain();
    },
    stop() {
      stopped = true;
      unsubscribe();
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
