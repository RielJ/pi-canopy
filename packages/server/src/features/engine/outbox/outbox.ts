/**
 * The `outbox` table (option1-rewrite.md, "Outbox"). A canopy tool's transaction writes one row per
 * message it sends (`SqliteTreeStore`); the dispatcher delivers rows after the commit and marks
 * each one `sent` once the host accepted it. A row stays `pending` until then, so a crash anywhere
 * between commit and acknowledgement leaves it to be sent again. The host's request markers make
 * that resend a no-op when the first send did land.
 */
import { z } from "zod";
import type { NodeDelivery } from "@/features/engine/ports/node-engine";
import type { Store, StoreTx } from "@/features/store/open-store";

export interface OutboxRow {
  readonly id: number;
  readonly delivery: NodeDelivery;
  /** Failed sends so far. */
  readonly attempts: number;
}

const RowSql = z.object({
  id: z.int(),
  node_id: z.string(),
  request_id: z.string(),
  kind: z.enum(["prompt", "steer", "followUp"]),
  payload: z.string(),
  attempts: z.int(),
});

const Payload = z.object({ text: z.string(), whenBusy: z.enum(["steer", "followUp"]).optional() });

function toRow(raw: unknown): OutboxRow {
  const row = RowSql.parse(raw);
  const { text, whenBusy } = Payload.parse(JSON.parse(row.payload));
  return {
    id: row.id,
    delivery: {
      nodeId: row.node_id,
      requestId: row.request_id,
      kind: row.kind,
      text,
      ...(whenBusy === undefined ? {} : { whenBusy }),
    },
    attempts: row.attempts,
  };
}

export interface Outbox {
  /** Unsent rows, oldest first. */
  pending(): OutboxRow[];
  /** True while an unsent row is addressed to `nodeId`. */
  hasPending(nodeId: string): boolean;
  markSent(id: number): void;
  /** Counts a failed send. `final` gives up on the row: it is never sent again. */
  recordFailure(id: number, error: string, options: { final: boolean }): void;
}

export function createOutbox({
  store,
  now = Date.now,
}: {
  readonly store: Store;
  readonly now?: () => number;
}): Outbox {
  const selectPending = store.db.prepare(
    `SELECT id, node_id, request_id, kind, payload, attempts FROM outbox
     WHERE state = 'pending' ORDER BY id`,
  );
  const selectPendingFor = store.db.prepare(
    "SELECT 1 FROM outbox WHERE state = 'pending' AND node_id = ? LIMIT 1",
  );
  const updateSent = store.db.prepare(
    "UPDATE outbox SET state = 'sent', updated_at = ? WHERE id = ? AND state = 'pending'",
  );
  const updateFailure = store.db.prepare(
    `UPDATE outbox SET attempts = attempts + 1, last_error = ?, state = ?, updated_at = ?
     WHERE id = ? AND state = 'pending'`,
  );

  return {
    pending: () => selectPending.all().map(toRow),
    hasPending: (nodeId) => selectPendingFor.get(nodeId) !== undefined,
    markSent(id) {
      store.transaction((tx) => {
        if (Number(updateSent.run(now(), id).changes) > 0) {
          tx.changed({ table: "outbox", key: String(id), op: "update" });
        }
      });
    },
    recordFailure(id, error, { final }) {
      store.transaction((tx) => {
        const state = final ? "failed" : "pending";
        if (Number(updateFailure.run(error, state, now(), id).changes) > 0) {
          tx.changed({ table: "outbox", key: String(id), op: "update" });
        }
      });
    },
  };
}

/**
 * Queues `deliveries` inside `tx`: they are sent after it commits, and never when it rolls back.
 * Nested in a caller's transaction, they commit with the caller's writes.
 */
export function enqueueDeliveries(
  tx: StoreTx,
  deliveries: readonly NodeDelivery[],
  at: number,
): void {
  const insert = tx.db.prepare(
    `INSERT INTO outbox (node_id, request_id, kind, payload, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const delivery of deliveries) {
    insert.run(
      delivery.nodeId,
      delivery.requestId,
      delivery.kind,
      JSON.stringify({ text: delivery.text, whenBusy: delivery.whenBusy }),
      at,
      at,
    );
    tx.changed({ table: "outbox", key: delivery.requestId, op: "insert" });
  }
}
