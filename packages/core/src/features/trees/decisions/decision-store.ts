/** The decisions of a tree, and how a node reads one. */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { Store } from "@/features/store/store";
import { stateName } from "../children/child-state";
import { idAndTitle } from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";

const DecisionRowSchema = z.object({
  id: z.number().int(),
  thread_id: z.string(),
  decision: z.string(),
  reason: z.string(),
  replaced_by: z.number().int().nullable(),
  /** 1: every node of the tree is told, not only those below the author. */
  whole_tree: z.number().int(),
});
export type DecisionRow = z.infer<typeof DecisionRowSchema>;

export function createDecisionStore({
  store,
  records,
}: {
  store: Pick<Store, "db">;
  records: Pick<ThreadRecords, "getThread">;
}) {
  const authorOf = (threadId: ThreadId): string => {
    const author = records.getThread(threadId);
    if (author === undefined) return "a deleted node";
    return author.lifecycle === "dropped"
      ? `${idAndTitle(author)}, ${stateName(author)}`
      : idAndTitle(author);
  };
  return {
    /** Every decision of the tree, also the replaced ones, oldest first. */
    ofTree: (treeId: TreeId): DecisionRow[] =>
      store.db
        .prepare(
          `SELECT decisions.* FROM decisions JOIN threads ON threads.id = decisions.thread_id
             WHERE threads.tree_id = ? ORDER BY decisions.id`,
        )
        .all(treeId)
        .map((row) => DecisionRowSchema.parse(row)),
    lineOf: (row: DecisionRow): string =>
      `${row.id}. ${row.decision} (${authorOf(row.thread_id)}) Why: ${row.reason}`,
  };
}
