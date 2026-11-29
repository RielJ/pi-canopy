/**
 * Thread-structure FR-L6: the HEAD of a HEAD-led feature hears once that every node below it has
 * finished. Fork synthesis only reaches a group's own parent, so without this the HEAD never learns
 * that a node below a Done node finished last. Pure text; `settleAfter` in `./lifecycle` decides
 * when to send it.
 */
import {
  MARK_FEATURE_DONE_TOOL_NAME,
  PROPOSE_THREADS_TOOL_NAME,
} from "@pi-canopy/shared/threads/agent-tools";
import { noteGaps } from "@pi-canopy/shared/journal/finish";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { firstSentence } from "./roll-up/roll-up-writer";

/** Request-id prefix of the input telling the HEAD its tree finished (tree metrics read it). */
export const TREE_DONE_REQUEST_PREFIX = "tree-done:";

/** One node of the finished tree, read in the commit. */
export type FinishedNode = { readonly id: string; readonly row: ThreadDoc };

/**
 * What the HEAD does next. Tree-roles I11: a feature launched from a UI card has no handoff doc,
 * so the HEAD checks it against its brief instead of an acceptance bar.
 */
function nextStep(barred: boolean): string {
  const bar = barred ? "its acceptance bar" : "your brief";
  return (
    `Check the feature against ${bar}: name the risks across areas, what is left, and the next ` +
    `step. If it meets ${barred ? "the bar" : "the brief"}, call ` +
    `${MARK_FEATURE_DONE_TOOL_NAME} with the feature summary. If not, say what is missing. For ` +
    `work that is left, propose the follow-up nodes with ${PROPOSE_THREADS_TOOL_NAME}: the user ` +
    "approves, edits or dismisses them."
  );
}

/** A finished tree and whether its root carries a handoff doc (an acceptance bar). */
export type FinishedTree = { readonly nodes: readonly FinishedNode[]; readonly barred: boolean };

function gateText(row: ThreadDoc): string {
  const gate = row.gate;
  if (gate === undefined) return "no code gate";
  const outside =
    gate.filesOutsideOwns.length === 0
      ? ""
      : `, ${gate.filesOutsideOwns.length} changed outside its paths`;
  return `${gate.result === "pass" ? "gate passed" : `gate ${gate.result}`}${outside}`;
}

function nodeLine({ id, row }: FinishedNode): string {
  const head = `- ${row.title} (id ${id})`;
  if (row.lifecycle === "dropped") {
    return `${head}: dropped${row.dropReason === null ? "" : ` (${row.dropReason})`}`;
  }
  const rolled =
    row.rolledUp === "server"
      ? ", rolled up by the server"
      : row.rolledUp === "agent"
        ? ", rolled up"
        : "";
  const sentence = row.summary === null ? "" : ` ${firstSentence(row.summary)}`;
  return `${head}: done, ${gateText(row)}${rolled}.${sentence}`;
}

/**
 * Tree workflow K7: the facts the server compiles for the HEAD's one tree-done turn. Every node
 * with its gate result, the open gaps from the notes, and the roll-ups an area lead wrote, which
 * were queued instead of waking the HEAD.
 */
export function treeFacts(nodes: readonly FinishedNode[]): string {
  const parts = [nodes.map(nodeLine).join("\n")];
  const gaps = nodes.flatMap(({ row }) =>
    row.lifecycle === "dropped" || row.summary === null
      ? []
      : noteGaps(row.summary).map((gap) => `- ${row.title}: ${gap}`),
  );
  if (gaps.length > 0) parts.push(`Open gaps from the nodes' notes:\n${gaps.join("\n")}`);
  const rollUps = nodes.flatMap(({ row }) =>
    row.rolledUp === "agent" && row.summary !== null
      ? [`### Roll-up: ${row.title}\n\n${row.summary}`]
      : [],
  );
  if (rollUps.length > 0) parts.push(...rollUps);
  return parts.join("\n\n");
}

/** Appended to the HEAD's synthesis when the group that settled held the tree's last open node. */
export function treeDoneNote({ nodes, barred }: FinishedTree): string {
  return [
    "[Tree done] Every node of your tree is finished:",
    treeFacts(nodes),
    nextStep(barred),
  ].join("\n\n");
}

/**
 * The HEAD's input when the tree's last open node sits below another node: every node with its
 * outcome, then the last node's summary, which went only to its own parent.
 */
export function treeDoneText({ nodes, barred }: FinishedTree, last: FinishedNode): string {
  const lastResult =
    last.row.lifecycle === "dropped"
      ? `${last.row.title} finished last: it was dropped.`
      : `${last.row.title} finished last. Its summary:\n\n${last.row.summary ?? "(no summary)"}`;
  return [
    "[Tree done] Every node of your tree is finished:",
    treeFacts(nodes),
    lastResult,
    nextStep(barred),
  ].join("\n\n");
}

/** One tree-done input per finish of `last`: a reopen and a second finish send another. */
export function treeDoneRequestId(last: FinishedNode): string {
  return `${TREE_DONE_REQUEST_PREFIX}${last.id}:${last.row.reopenRequestId ?? "first"}`;
}
