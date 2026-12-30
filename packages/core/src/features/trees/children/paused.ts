/**
 * A node that has not started is paused while it waits for a dropped node (D3): that work never
 * comes, so its lead says what to do. Nothing is stored: the wait on a dropped node says it, and
 * reopening that node makes it an ordinary wait again.
 *
 * The node it comes after is another matter. Whoever dropped that one chose what happens to the
 * nodes after it, so it pauses nothing, and neither do the dropped nodes above it in the same line.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { idAndTitle } from "../messages/node-texts";
import type { ThreadRecord } from "../records/thread-records";

/** Every thread of the tree by id. */
export type Members = ReadonlyMap<ThreadId, ThreadRecord>;

export const byThreadId = (members: readonly ThreadRecord[]): Members =>
  new Map(members.map((node) => [node.id, node]));

/** The dropped nodes that keep a draft from starting. */
export function pausedBy(node: ThreadRecord, members: Members): ThreadRecord[] {
  if (node.lifecycle !== "draft") return [];
  const line = new Set<ThreadId>();
  for (let at = node.afterId; at !== null && !line.has(at);) {
    line.add(at);
    const above = members.get(at);
    at = above?.lifecycle === "dropped" ? above.afterId : null;
  }
  return node.dependsOn.flatMap((id) => {
    const dep = members.get(id);
    if (dep?.lifecycle !== "dropped" || id === node.afterId) return [];
    // A wait it took over with its place has no reason; one with a reason was asked for.
    return line.has(id) && node.needs[id] === undefined ? [] : [dep];
  });
}

/** `3A "Colours" (the shared colour file)`. */
export const waitText = (node: Pick<ThreadRecord, "needs">, dep: ThreadRecord): string => {
  const need = node.needs[dep.id];
  return `${idAndTitle(dep)}${need === undefined ? "" : ` (${need})`}`;
};

/** What a lead reads when nodes are paused, with the ways out. */
export function pausedText(paused: readonly ThreadRecord[], members: Members): string {
  const lines = paused.map(
    (node) =>
      `- ${idAndTitle(node)} waited for ${pausedBy(node, members)
        .map((dep) => waitText(node, dep))
        .join(" and ")}`,
  );
  return [
    "Paused, because a node they need is dropped:",
    ...lines,
    "None of these starts until you change `waitsFor` with `update_node` (leave the dropped node " +
      "out, or name another one) or remove it.",
  ].join("\n");
}

/** Its nearest lead that runs; a lead that has not started reads no messages. */
export function runningLead(node: ThreadRecord, members: Members): ThreadId | undefined {
  const seen = new Set<ThreadId>();
  for (let at = node.parentId; at !== null && !seen.has(at);) {
    seen.add(at);
    const lead = members.get(at);
    if (lead === undefined) return undefined;
    if (lead.lifecycle === "active" || lead.parentId === null) return lead.id;
    at = lead.parentId;
  }
  return undefined;
}
