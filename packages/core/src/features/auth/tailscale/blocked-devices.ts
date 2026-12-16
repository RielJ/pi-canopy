/**
 * Tailnet devices that may not sign in with Tailscale. A device lands here when one of its
 * sessions is deleted before it expired: Revoke in Settings, Sign out, or `sessions revoke --all`.
 * Without this, a revoked device would sign straight back in on its next visit. Pairing the device
 * with a link takes it off the list.
 *
 * Stored in `auth.sqlite`, in a table better-auth does not manage.
 */
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export type BlockedDevices = {
  isBlocked(nodeId: string): boolean;
  block(input: { nodeId: string; name: string; now: number }): void;
  unblock(nodeId: string): void;
};

const BlockedRowSchema = z.object({ node_id: z.string() });

export function openBlockedDevices(database: DatabaseSync): BlockedDevices {
  database.exec(`CREATE TABLE IF NOT EXISTS tailscale_blocked_device (
    node_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    blocked_at INTEGER NOT NULL
  ) STRICT`);
  const find = database.prepare("SELECT node_id FROM tailscale_blocked_device WHERE node_id = ?");
  const insert = database.prepare(
    `INSERT INTO tailscale_blocked_device (node_id, name, blocked_at) VALUES (?, ?, ?)
     ON CONFLICT (node_id) DO UPDATE SET name = excluded.name, blocked_at = excluded.blocked_at`,
  );
  const remove = database.prepare("DELETE FROM tailscale_blocked_device WHERE node_id = ?");
  return {
    isBlocked: (nodeId) => BlockedRowSchema.safeParse(find.get(nodeId)).success,
    block: ({ nodeId, name, now }) => {
      insert.run(nodeId, name, now);
    },
    unblock: (nodeId) => {
      remove.run(nodeId);
    },
  };
}
