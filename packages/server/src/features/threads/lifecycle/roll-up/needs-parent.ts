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
 * - A Build child whose code gate passed does not, unless it has `acceptManual` bars the reviewer
 *   did not approve (K8): no reviewer ran, or the review failed to run.
 * - Everything else does: a landing that conflicted past its resolutions (U4a), a gate that failed
 *   after retries, `env` or `none`, a child with no gate
 *   (Discuss nodes, hand-made threads, nodes that finished without `finish`).
 */
export function needsParent(row: ThreadDoc): boolean {
  if (row.deletedAt !== undefined || row.lifecycle === "dropped") return false;
  if (row.lifecycle !== "completed") return true;
  if (row.rolledUp !== undefined) return false;
  // U4a: a node whose landing conflicted past its resolutions has not landed; the parent decides.
  if (row.landing?.toParent === true) return true;
  const gate = row.gate;
  if (gate === undefined) return true;
  if (gate.result !== "pass" || gate.toParent) return true;
  // K8: manual bars need the parent unless the reviewer approved them (or all need you).
  return gate.manual > 0 && gate.review?.verdict !== "approve";
}
