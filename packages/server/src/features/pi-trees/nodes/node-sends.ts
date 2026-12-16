/**
 * The user's messages and Stop for a pi node (S41c). A message is an outbox `prompt`: it starts a
 * turn on an idle node, and a busy node takes it the way the composer asked (`steer` or
 * `followUp`). The outbox delivers it after the commit and retries it across a restart.
 */
import { enqueueDeliveries } from "@/features/engine/outbox/outbox";
import type { NodeEngine } from "@/features/engine/ports/node-engine";
import type { TreeReader } from "@/features/engine/ports/tree-store";
import type { PiNodeSends } from "@/features/runs/messaging/pi-node-sends";
import type { Store } from "@/features/store/open-store";
import { isDropped } from "../children/children";
import type { TreeRows } from "../tree-rows";

/** The outbox request id of the user's message `requestId`. */
export function userSendRequestId(requestId: string): string {
  return `user:${requestId}`;
}

export function createPiNodeSends({
  store,
  rows,
  reader,
  engine,
  now,
}: {
  readonly store: Store;
  readonly rows: TreeRows;
  readonly reader: TreeReader;
  readonly engine: NodeEngine;
  readonly now: () => number;
}): PiNodeSends {
  /** Why the node takes no message, or undefined when it does. */
  async function refusal(nodeId: string) {
    const node = rows.node(nodeId);
    if (node === undefined) return { kind: "not_found" } as const;
    if (rows.tree(node.treeId)?.archived === true) {
      return { kind: "conflict", message: "This tree is closed. Reopen it to send." } as const;
    }
    const record = await reader.node(nodeId);
    if (record !== undefined && (await isDropped(reader, record))) {
      return { kind: "conflict", message: "This node was removed from its tree." } as const;
    }
    return undefined;
  }

  return {
    async send(nodeId, { requestId, text, whenBusy }) {
      const refused = await refusal(nodeId);
      if (refused !== undefined) return refused;
      const id = userSendRequestId(requestId);
      store.transaction((tx) => {
        const queued = tx.db.prepare("SELECT 1 FROM outbox WHERE request_id = ?").get(id);
        if (queued !== undefined) return;
        enqueueDeliveries(tx, [{ nodeId, requestId: id, kind: "prompt", text, whenBusy }], now());
      });
      return { kind: "accepted" };
    },
    async abort(nodeId) {
      if (rows.node(nodeId) === undefined) return { kind: "not_found" };
      await engine.abort(nodeId);
      return { kind: "accepted" };
    },
  };
}
