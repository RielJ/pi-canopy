/**
 * A node that has not started is paused while it waits for what never comes (D3): the work of a
 * dropped node, or a thing that the other node did not hand over. Its lead says what to do. That it
 * is paused is not stored: the wait says it, and reopening the other node makes it an ordinary wait
 * again.
 *
 * The node it comes after is another matter. Whoever dropped that one chose what happens to the
 * nodes after it, so it pauses nothing, and neither do the dropped nodes above it in the same line.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { findStuck } from "@pi-canopy/shared/places/stuck-check";
import { canopyNote, idAndTitle } from "../messages/node-texts";
import type { ThreadRecord } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { waitState } from "./child-state";
import { checkedNode } from "./placement";

/** Every thread of the tree by id. */
export type Members = ReadonlyMap<ThreadId, ThreadRecord>;

export const byThreadId = (members: readonly ThreadRecord[]): Members =>
  new Map(members.map((node) => [node.id, node]));

/** What it waits for that can still come. */
export const openWaits = (node: ThreadRecord, members: Members): ThreadRecord[] =>
  node.dependsOn
    .flatMap((id) => members.get(id) ?? [])
    .filter((dep) => waitState(node, dep) === "open");

/** The nodes that keep a draft from starting because what it needs from them never comes. */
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
    if (dep === undefined || id === node.afterId || waitState(node, dep) !== "lost") return [];
    // A wait it took over with its place has no reason; one with a reason was asked for.
    return line.has(id) && node.needs[id] === undefined ? [] : [dep];
  });
}

/** `3A "Colours" (the shared colour file)`. */
export const waitText = (node: Pick<ThreadRecord, "needs">, dep: ThreadRecord): string => {
  const need = node.needs[dep.id];
  return `${idAndTitle(dep)}${need === undefined ? "" : ` (${need})`}`;
};

/** `3A "Colours" (the shared colour file), which is dropped`: why that never comes. */
export function lostText(node: Pick<ThreadRecord, "needs">, dep: ThreadRecord): string {
  const why =
    dep.lifecycle === "dropped"
      ? "is dropped"
      : dep.lifecycle === "completed"
        ? "is done and did not hand it over"
        : "cannot hand it over";
  return `${waitText(node, dep)}, which ${why}`;
}

/** What a lead reads when nodes are paused, with the ways out. */
export function pausedText(paused: readonly ThreadRecord[], members: Members): string {
  const lines = paused.map(
    (node) =>
      `- ${idAndTitle(node)} waited for ${pausedBy(node, members)
        .map((dep) => lostText(node, dep))
        .join(" and ")}`,
  );
  return [
    "Paused, because what they need does not come:",
    ...lines,
    "None of these starts until you change `waitsFor` with `update_node` (leave that node " +
      "out, or name another one) or remove it.",
  ].join("\n");
}

/**
 * Posts one message to each lead of paused nodes. The text for `readerId`, who reads about them
 * anyway, is returned instead.
 */
export function tellPaused(
  outbox: Pick<NodeOutbox, "post">,
  {
    paused,
    members,
    why,
    readerId,
    key,
  }: {
    readonly paused: readonly ThreadRecord[];
    readonly members: Members;
    /** What happened, for a lead who does not know. */
    readonly why: string;
    readonly readerId?: ThreadId;
    /** Unique per event. */
    readonly key: string;
  },
): string | undefined {
  const byLead = new Map<ThreadId, ThreadRecord[]>();
  for (const node of paused) {
    const leadId = runningLead(node, members) ?? readerId;
    if (leadId !== undefined) byLead.set(leadId, [...(byLead.get(leadId) ?? []), node]);
  }
  for (const [leadId, nodes] of byLead) {
    if (leadId === readerId) continue;
    outbox.post({
      key: `paused:${key}:${leadId}`,
      threadId: leadId,
      text: canopyNote(`${why}\n\n${pausedText(nodes, members)}`),
    });
  }
  const mine = readerId === undefined ? undefined : byLead.get(readerId);
  return mine === undefined ? undefined : pausedText(mine, members);
}

/**
 * Nodes that wait for each other for ever, one list per loop, each node before the one it waits for.
 * No edit makes such a loop; reopening a dropped node can, because others could wait for its lead
 * while it was dropped. Of loops that share a node, only one is found.
 */
export function stuckLoops(members: Members): ThreadRecord[][] {
  const loops: ThreadRecord[][] = [];
  const nodes = new Map([...members.values()].map((node) => [node.id, checkedNode(node)]));
  for (;;) {
    const error = findStuck([...nodes.values()]);
    if (error?.kind !== "stuck") return loops;
    loops.push(error.loop.flatMap((id) => members.get(id) ?? []));
    // Taken out, so the next search finds another loop.
    for (const id of error.loop) {
      const node = nodes.get(id);
      if (node !== undefined) nodes.set(id, { ...node, progress: "done" });
    }
  }
}

/** What a lead reads about the loops it can take apart. */
export function stuckText(loops: readonly (readonly ThreadRecord[])[], members: Members): string {
  const isInside = (node: ThreadRecord, leadId: ThreadId): boolean => {
    const seen = new Set<ThreadId>();
    for (let at = node.parentId; at !== null && !seen.has(at);) {
      if (at === leadId) return true;
      seen.add(at);
      at = members.get(at)?.parentId ?? null;
    }
    return false;
  };
  const lines = loops.flatMap((loop) =>
    loop.map((node) => {
      const isDraft = node.lifecycle === "draft";
      const waits = isDraft ? loop.filter(({ id }) => node.dependsOn.includes(id)) : [];
      const lead = loop.find(({ id, lifecycle }) => id === node.parentId && lifecycle === "draft");
      const inside = loop.filter((other) => isInside(other, node.id));
      const reasons = [
        ...(waits.length === 0
          ? []
          : [`waits for ${waits.map((dep) => waitText(node, dep)).join(" and ")}`]),
        ...(isDraft && lead !== undefined
          ? [`starts only after its lead ${idAndTitle(lead)}`]
          : []),
        ...(inside.length === 0
          ? []
          : [`is done only when ${inside.map(idAndTitle).join(" and ")} inside it is`]),
      ];
      return `- ${idAndTitle(node)} ${reasons.join(", and ")}`;
    }),
  );
  return [
    "These nodes now wait for each other for ever:",
    ...lines,
    "Take one of these waits out with `update_node`: change `waitsFor`, or use `startEarly` for the " +
      "node it comes after. Or remove one of the nodes. Then call `list_nodes`: it marks nodes that " +
      "are still stuck.",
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
