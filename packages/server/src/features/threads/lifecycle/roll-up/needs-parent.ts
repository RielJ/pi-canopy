/**
 * Tree workflow K5: the parent runs only for children that need it. In a HEAD-led tree a settle
 * lists only those children, and a settle where none need the parent sends no parent turn.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

/**
 * Whether a settled child needs its parent's judgment.
 *
 * - A dropped child does not: someone already decided.
 * - A rolled-up sub-head does not: it judged its own area, or the server rolled it up (K6).
 * - A Build child whose code gate passed does not, unless it has `acceptManual` bars, which a
 *   reviewer judges (K8).
 * - Everything else does: a gate that failed after retries, `env` or `none`, a child with no gate
 *   (Discuss nodes, hand-made threads, nodes that finished without `finish`).
 */
export function needsParent(row: ThreadDoc): boolean {
  if (row.deletedAt !== undefined || row.lifecycle === "dropped") return false;
  if (row.lifecycle !== "completed") return true;
  if (row.rolledUp !== undefined) return false;
  const gate = row.gate;
  if (gate === undefined) return true;
  return gate.result !== "pass" || gate.toParent || gate.manual > 0;
}
