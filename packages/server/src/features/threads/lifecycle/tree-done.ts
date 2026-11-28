/**
 * Thread-structure FR-L6: the HEAD of a HEAD-led feature hears once that every node below it has
 * finished. Fork synthesis only reaches a group's own parent, so without this the HEAD never learns
 * that a node below a Done node finished last. Pure text; `settleAfter` in `./lifecycle` decides
 * when to send it.
 */
import { MARK_FEATURE_DONE_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

/** Request-id prefix of the input telling the HEAD its tree finished (tree metrics read it). */
export const TREE_DONE_REQUEST_PREFIX = "tree-done:";

/** One node of the finished tree, read in the commit. */
export type FinishedNode = { readonly id: string; readonly row: ThreadDoc };

const NEXT_STEP =
  "Check the feature against its acceptance bar. If it meets it, call " +
  `${MARK_FEATURE_DONE_TOOL_NAME} with the feature summary. If not, say what is missing.`;

/** Appended to the HEAD's synthesis when the group that settled held the tree's last open node. */
export const TREE_DONE_NOTE = `Every node of your tree is finished. ${NEXT_STEP}`;

function nodeLine({ id, row }: FinishedNode): string {
  const outcome =
    row.lifecycle === "dropped"
      ? `dropped${row.dropReason === null ? "" : ` (${row.dropReason})`}`
      : "done";
  return `- ${row.title} (id ${id}): ${outcome}`;
}

/**
 * The HEAD's input when the tree's last open node sits below another node: every node with its
 * outcome, then the last node's summary, which went only to its own parent.
 */
export function treeDoneText(nodes: readonly FinishedNode[], last: FinishedNode): string {
  const lastResult =
    last.row.lifecycle === "dropped"
      ? `${last.row.title} finished last: it was dropped.`
      : `${last.row.title} finished last. Its summary:\n\n${last.row.summary ?? "(no summary)"}`;
  return [
    "[Tree done] Every node of your tree is finished:",
    nodes.map(nodeLine).join("\n"),
    lastResult,
    NEXT_STEP,
  ].join("\n\n");
}

/** One tree-done input per finish of `last`: a reopen and a second finish send another. */
export function treeDoneRequestId(last: FinishedNode): string {
  return `${TREE_DONE_REQUEST_PREFIX}${last.id}:${last.row.reopenRequestId ?? "first"}`;
}
