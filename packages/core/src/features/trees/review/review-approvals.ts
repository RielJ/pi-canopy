/**
 * The user's approval of a tree's changes (pi-kit RS-3, RS-4). The next turn that starts anywhere
 * in the tree takes it back.
 */
import type { TreeId, Ts } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { Store } from "@/features/store/store";

const RowSchema = z.object({ approved_at: z.number() });

export interface ReviewApprovals {
  approvedAt(treeId: TreeId): Ts | undefined;
  save(treeId: TreeId): Ts;
  /** A turn started in the tree. */
  turnStarted(treeId: TreeId): void;
  /** Goes up with each turn of the tree, so an approval can tell that one started meanwhile. */
  turnCount(treeId: TreeId): number;
}

export function createReviewApprovals({
  store,
  now = Date.now,
}: {
  store: Pick<Store, "db">;
  now?: () => Ts;
}): ReviewApprovals {
  const { db } = store;
  const turns = new Map<TreeId, number>();
  const turnCount = (treeId: TreeId): number => turns.get(treeId) ?? 0;
  return {
    approvedAt(treeId) {
      const row = db
        .prepare("SELECT approved_at FROM review_approvals WHERE tree_id = ?")
        .get(treeId);
      return row === undefined ? undefined : RowSchema.parse(row).approved_at;
    },
    save(treeId) {
      const at = now();
      db.prepare(
        `INSERT INTO review_approvals (tree_id, approved_at) VALUES (?, ?)
           ON CONFLICT (tree_id) DO UPDATE SET approved_at = excluded.approved_at`,
      ).run(treeId, at);
      return at;
    },
    turnStarted(treeId) {
      turns.set(treeId, turnCount(treeId) + 1);
      db.prepare("DELETE FROM review_approvals WHERE tree_id = ?").run(treeId);
    },
    turnCount,
  };
}
