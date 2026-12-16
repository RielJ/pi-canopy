/**
 * Keeps nodes that `remove_node` dropped stopped. A dropped node's run is aborted when it is
 * dropped, but messages queued for it before then still sit in the outbox, and a card it left open
 * could resume it on a late answer. This wraps the pi {@link NodeEngine} so that:
 *
 * - a delivery to a dropped node is swallowed: the outbox marks the row sent and the node's
 *   session is never opened for it;
 * - stopping a dropped node also withdraws its open cards, so a late answer is refused instead of
 *   resuming it.
 *
 * A node in a closed tree (`frozen`) is treated the same way until the tree reopens.
 *
 * Aborting a node that is not dropped (the user's Stop) leaves its cards alone.
 */
import type { NodeEngine } from "@/features/engine/ports/node-engine";
import type { TreeReader } from "@/features/engine/ports/tree-store";
import { isDropped } from "./children";

export interface DroppedEngineOptions {
  readonly engine: NodeEngine;
  readonly reader: TreeReader;
  /** Withdraws the node's open cards. */
  readonly withdrawCards: (nodeId: string) => void;
  /** A delivery that was swallowed because its node is dropped. */
  readonly onSkip?: (nodeId: string, requestId: string) => void;
  /** True while the node's tree is closed. */
  readonly frozen?: (nodeId: string) => boolean;
}

export function droppedAwareEngine(options: DroppedEngineOptions): NodeEngine {
  const { engine, reader, withdrawCards, frozen = () => false } = options;
  async function dropped(nodeId: string): Promise<boolean> {
    if (frozen(nodeId)) return true;
    const node = await reader.node(nodeId);
    return node !== undefined && (await isDropped(reader, node));
  }
  return {
    state: (nodeId) => engine.state(nodeId),
    async deliver(delivery) {
      if (await dropped(delivery.nodeId)) {
        options.onSkip?.(delivery.nodeId, delivery.requestId);
        return;
      }
      await engine.deliver(delivery);
    },
    async abort(nodeId) {
      await engine.abort(nodeId);
      if (await dropped(nodeId)) withdrawCards(nodeId);
    },
  };
}
