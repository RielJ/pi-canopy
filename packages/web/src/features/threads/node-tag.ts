/** How the UI names a node: its ID in the tree (`3A.4A`). Its older number stays findable. */
import { parseNodeRef } from "@pi-canopy/shared/places/node-label";
import type { ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";

type Named = Partial<Pick<ThreadSummary, "nodeLabel" | "number" | "shortId">>;

/** `3A.4A`; `#14` or the short id from a server that sends no ID. Undefined: none was sent. */
export function nodeTag({ nodeLabel, number, shortId }: Named): string | undefined {
  return nodeLabel ?? (number === undefined ? shortId : `#${number}`);
}

/** `3A.4A Parser`, or the title alone. */
export function tagAndTitle(node: Named & { readonly title: string }): string {
  const tag = nodeTag(node);
  return tag === undefined ? node.title : `${tag} ${node.title}`;
}

/** What hovering an ID shows. Undefined when there is no number, or the tag is the number. */
export function numberHint({ nodeLabel, number }: Named): string | undefined {
  return nodeLabel === undefined || number === undefined ? undefined : `Number #${number}`;
}

/** Whether `word` names this node: `3a.4a`, `#14` or `14`. */
export function isNodeRef({ nodeLabel, number }: Named, word: string): boolean {
  const ref = parseNodeRef(word);
  if (ref === null) return false;
  return ref.kind === "label" ? ref.label === nodeLabel : ref.number === number;
}
