/**
 * When a pi child is done. A child is done once it goes quiet: its session went idle after a run,
 * and nothing it waits on is still open. Done starts the children that waited on it in the same
 * transaction (`settleChild`), so the wave advances.
 *
 * Quiet means all of these hold:
 * - no message to it is still in the outbox (it would run again);
 * - no ask it sent is unanswered (the answer arrives as a message and runs it again);
 * - none of its own children is unsettled (a sub-head waits on its children's reports).
 *
 * A child that is not `started` (waiting, done, dropped, or a HEAD that is no child) is left alone.
 *
 * A quiet child then lands (`land`, a build child's branch onto its parent's): git runs outside
 * the transaction, so quiet is checked again before the child settles. A landing that holds (a
 * merge conflict the child must resolve) leaves the child started.
 */
import type { TreeStore, TreeTx } from "@/features/engine/ports/tree-store";
import { AskDocs } from "@/features/journal/node-messages/node-message-docs";
import { childKey, childrenOf, isSettled, PiChildDocs, settleChild } from "./children";

export interface SettleWhenQuietInput {
  readonly store: TreeStore;
  readonly nodeId: string;
  /** True while the outbox holds an unsent message to the node. */
  readonly hasPendingDelivery: (nodeId: string) => boolean;
  /** Lands a quiet child's work; "hold" keeps it started. Default: nothing to land. */
  readonly land?: (nodeId: string) => Promise<"go" | "hold">;
}

export type SettleResult =
  | { readonly kind: "settled"; readonly started: readonly string[] }
  | { readonly kind: "held"; readonly by: "delivery" | "ask" | "children" | "landing" }
  | { readonly kind: "not-started" };

export async function settleWhenQuiet({
  store,
  nodeId,
  hasPendingDelivery,
  land,
}: SettleWhenQuietInput): Promise<SettleResult> {
  if (land !== undefined) {
    const quiet = await store.transact(async (tx) => readiness(tx, nodeId, hasPendingDelivery));
    if (quiet !== undefined) return quiet;
    if ((await land(nodeId)) === "hold") return { kind: "held", by: "landing" };
  }
  return store.transact(async (tx): Promise<SettleResult> => {
    const notReady = await readiness(tx, nodeId, hasPendingDelivery);
    if (notReady !== undefined) return notReady;
    return { kind: "settled", started: await settleChild(tx, nodeId) };
  });
}

/** Why the node cannot settle now, or undefined when it can. */
async function readiness(
  tx: TreeTx,
  nodeId: string,
  hasPendingDelivery: (nodeId: string) => boolean,
): Promise<Exclude<SettleResult, { kind: "settled" }> | undefined> {
  const node = await tx.node(nodeId);
  if (node === undefined) return { kind: "not-started" };
  const child = await tx.read(PiChildDocs, childKey(node.treeId, node.id));
  if (child?.state !== "started") return { kind: "not-started" };
  const held = await holdOf(tx, node.treeId, nodeId, hasPendingDelivery);
  return held === undefined ? undefined : { kind: "held", by: held };
}

async function holdOf(
  tx: TreeTx,
  treeId: string,
  nodeId: string,
  hasPendingDelivery: (nodeId: string) => boolean,
): Promise<"delivery" | "ask" | "children" | undefined> {
  if (hasPendingDelivery(nodeId)) return "delivery";
  const asks = await tx.list(AskDocs, treeId);
  if (asks.some(({ value }) => value.from === nodeId && value.answer === undefined)) return "ask";
  const children = await childrenOf(tx, treeId);
  if (children.some(({ value }) => value.parentId === nodeId && !isSettled(value.state))) {
    return "children";
  }
  return undefined;
}
