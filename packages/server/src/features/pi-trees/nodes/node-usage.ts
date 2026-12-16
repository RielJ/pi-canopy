/**
 * Pi nodes' spend (option1-rewrite.md slice 36): each `turn_end` goes into the usage ledger, and
 * at start the turns a crash missed are read back from the session files.
 *
 * A node whose status is `idle` or `closed` settled after its last `turn_end`, which the ledger
 * recorded on the spot, so only nodes that were mid-run (`running`, `waiting`, `interrupted`) are
 * read back.
 */
import type { UsageLedger, UsageOwner } from "@/features/engine/usage/usage-ledger";
import type { NodeStatus, TreeRows } from "../tree-rows";

const MID_RUN: ReadonlySet<NodeStatus> = new Set(["running", "waiting", "interrupted"]);

export const nodeOwner = (nodeId: string): UsageOwner => ({ kind: "node", id: nodeId });

/** Reads back the turns of every mid-run node; returns how many rows it added. */
export async function backfillNodeUsage({
  rows,
  ledger,
}: {
  readonly rows: TreeRows;
  readonly ledger: UsageLedger;
}): Promise<number> {
  let added = 0;
  for (const tree of rows.trees()) {
    for (const node of rows.nodes(tree.id)) {
      if (node.sessionFile === undefined || !MID_RUN.has(node.status)) continue;
      added += await ledger.backfill(nodeOwner(node.id), node.sessionFile);
    }
  }
  return added;
}
