/**
 * Ids of pi-engine trees and nodes (option1-rewrite.md, "Store"). A node's id is `pt_<uuid>`, so
 * request routing tells it from a Durable thread id, which is always decimal. A tree's id is a
 * number: its display number, above every tree that existed when it was created.
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PI_NODE_ID_PATTERN } from "@pi-canopy/shared/engine/tree-engine";
import { z } from "zod";

export const PI_NODE_PREFIX = "pt_";

export const PiNodeIdSchema = z.string().regex(PI_NODE_ID_PATTERN).brand<"PiNodeId">();
export type PiNodeId = z.infer<typeof PiNodeIdSchema>;

/** True for a pi-engine node's id; false for a Durable thread id or a Terminal tab. */
export function isPiThreadId(id: string): id is PiNodeId {
  return PiNodeIdSchema.safeParse(id).success;
}

export function newPiNodeId(): PiNodeId {
  return PiNodeIdSchema.parse(`${PI_NODE_PREFIX}${randomUUID()}`);
}

/**
 * The id the next tree gets: one more than the largest of `legacyMax` and every tree in `db`. Call
 * it inside the transaction that inserts the tree.
 *
 * `legacyMax` is the largest Durable root id now. Durable keeps minting ids for its own trees, so a
 * later Durable root can share a number with a pi tree; the two never meet in routing, because a
 * pi tree is addressed by its nodes' `pt_` ids.
 */
export function nextTreeId(db: DatabaseSync, legacyMax: number): number {
  const row = db.prepare("SELECT COALESCE(MAX(id), 0) AS max FROM trees").get();
  const own = z.object({ max: z.int() }).parse(row).max;
  return Math.max(own, Math.trunc(legacyMax)) + 1;
}
