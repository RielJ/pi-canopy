/**
 * Engine-neutral port to a node's session (option1-rewrite.md R5). Canopy tools never call it
 * directly: they queue messages with `TreeTx.send`, and the outbox dispatcher hands each one to
 * `deliver` after the transaction commits. The Durable engine sends into the node's conversation;
 * the pi engine sends `session.prompt` / `steer` / `followUp` to the node's host.
 */

/**
 * How a message reaches the node's agent. `prompt` starts a turn on an idle node, `steer` lands
 * after the current tool call of a running one, `followUp` after its current turn.
 */
export type DeliveryKind = "prompt" | "steer" | "followUp";

/** How a busy node queues a `prompt`. */
export type WhenBusy = "steer" | "followUp";

export interface NodeDelivery {
  readonly nodeId: string;
  /** Unique per message. A delivery with a known id is not applied again. */
  readonly requestId: string;
  readonly kind: DeliveryKind;
  readonly text: string;
  /**
   * `prompt` only: a node that is busy when the message arrives queues it this way instead of
   * refusing it. The engine decides at delivery time, so a message queued while the node ran still
   * starts a turn if the node has gone idle since.
   */
  readonly whenBusy?: WhenBusy;
}

/**
 * - `running`: a turn is in progress.
 * - `waiting`: the turn is paused on the user (a card) or on background work.
 * - `idle`: no turn; the next `prompt` starts one.
 * - `closed`: the session is closed; a delivery reopens it.
 */
export type NodeRunState = "running" | "waiting" | "idle" | "closed";

export interface NodeEngine {
  /** Undefined for an unknown node. */
  state(nodeId: string): Promise<NodeRunState | undefined>;
  /**
   * Hands one message to the node's session. Idempotent on `requestId`: delivering the same id
   * again changes nothing, so the reconciler may retry a delivery whose outcome it does not know.
   */
  deliver(delivery: NodeDelivery): Promise<void>;
  /** Stops the node's current turn. No-op on a node that is not running. */
  abort(nodeId: string): Promise<void>;
}
