/**
 * Starts the outbox on server boot and brings it back in line after a crash. Rows the last run
 * left `pending` are sent again: some never left the server, some reached a host that died before
 * pi accepted them, and some pi accepted before the server could mark them `sent`. The host's
 * request markers tell the last case apart and turn its resend into a no-op, so every case ends
 * with one delivery and the row marked `sent`.
 */
import type { NodeEngine } from "@/features/engine/ports/node-engine";
import type { Store } from "@/features/store/open-store";
import {
  createOutboxDispatcher,
  type DispatcherOptions,
  type OutboxDispatcher,
} from "./dispatcher";
import { createOutbox } from "./outbox";

export interface OutboxRuntime {
  readonly dispatcher: OutboxDispatcher;
  /**
   * Sends what is still pending. Call it when a host comes back, so messages that failed while it
   * was gone go out without waiting for their retry timer.
   */
  reconcile(): Promise<void>;
  /** True while an unsent message is addressed to `nodeId`. */
  hasPending(nodeId: string): boolean;
  stop(): void;
}

export function startOutbox({
  store,
  engine,
  ...rest
}: {
  readonly store: Store;
  readonly engine: NodeEngine;
} & Omit<DispatcherOptions, "store" | "engine" | "outbox">): OutboxRuntime {
  const outbox = createOutbox({ store, ...(rest.now === undefined ? {} : { now: rest.now }) });
  const dispatcher = createOutboxDispatcher({ store, outbox, engine, ...rest });
  // Rows left from the last run; new rows start their own pass when their transaction commits.
  dispatcher.drain().catch(rest.onError);
  return {
    dispatcher,
    reconcile: () => dispatcher.retryNow(),
    hasPending: (nodeId) => outbox.hasPending(nodeId),
    stop: () => dispatcher.stop(),
  };
}
