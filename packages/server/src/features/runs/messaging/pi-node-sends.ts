/**
 * The composer's way into a pi node (option1-rewrite.md S41c). `POST /threads/:id/messages` and
 * `/abort` hand a `pt_` id here instead of to the Durable message service; the pi-trees feature
 * implements it.
 */
import type { WhenBusy } from "@/features/engine/ports/node-engine";
import type { SendResult } from "../messages";

export interface PiNodeSends {
  /**
   * Queues the user's message for the node. Idempotent on `requestId`: a replay queues nothing and
   * is accepted again.
   */
  send(
    nodeId: string,
    input: { readonly requestId: string; readonly text: string; readonly whenBusy: WhenBusy },
  ): Promise<SendResult>;
  /** Stops the node's current turn. */
  abort(nodeId: string): Promise<SendResult>;
}
