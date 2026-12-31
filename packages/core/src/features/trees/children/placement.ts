/**
 * Where nodes go in their tree, worked out before anything is written. Every edit that adds a node
 * or changes a place or a wait goes through here, so none leaves nodes stuck on each other (W5).
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { type CheckedNode, findStuck } from "@pi-canopy/shared/places/stuck-check";
import { idAndTitle } from "../messages/node-texts";
import {
  handOversAfter,
  linksAfter,
  type ThreadPatch,
  type ThreadRecord,
  type ThreadRecords,
} from "../records/thread-records";
import { isOpen } from "./child-state";
import type { Found } from "./subtree";

/** A node with its place and waits. Without a `label`, it is not written yet. */
export type Placed = Pick<
  ThreadRecord,
  | "id"
  | "title"
  | "number"
  | "parentId"
  | "afterId"
  | "startedEarly"
  | "dependsOn"
  | "handOvers"
  | "lifecycle"
  | "archived"
> &
  Partial<Pick<ThreadRecord, "label">>;

export const checkedNode = (node: Placed): CheckedNode => ({
  id: node.id,
  parentId: node.parentId,
  afterId: node.afterId,
  startedEarly: node.startedEarly,
  progress: !isOpen(node) ? "done" : node.lifecycle === "draft" ? "waiting" : "started",
  waits: node.dependsOn
    .filter((id) => id !== node.afterId)
    .map((id) => {
      const state = node.handOvers[id];
      if (state === undefined) return { kind: "all", id };
      // A refused one holds up nothing either: the lead takes it out.
      return { kind: "one", id, isHandedOver: state === "handed_over" || state === "refused" };
    }),
  needs: [],
});

/**
 * Why the tree cannot be as `changed` says. A tree that is stuck already takes any edit, or nobody
 * could repair it.
 */
export function stuckProblem(
  members: readonly Placed[],
  changed: readonly Placed[],
): string | undefined {
  const byId = new Map([...members, ...changed].map((node) => [node.id, node]));
  const error = findStuck([...byId.values()].map(checkedNode));
  if (error === null || findStuck(members.map(checkedNode)) !== null) return undefined;
  const names = error.loop.flatMap((id) => byId.get(id) ?? []).map(idAndTitle);
  return error.kind === "stuck"
    ? `Not changed: these nodes would wait for each other for ever: ${names.join(", ")}. ` +
        "A node also waits for its lead to start, and a lead for every node inside it to be done. " +
        "Take out one of the waits."
    : `Not changed: each of these nodes would have to be below the other: ${names.join(", ")}. ` +
        "Take out one of the waits, or pick another place.";
}

/** Why `patches` to the places or waits of nodes cannot be written. Checks them all at once. */
export function patchProblem(
  members: readonly ThreadRecord[],
  patches: ReadonlyMap<ThreadId, ThreadPatch>,
): string | undefined {
  const isFinished = (id: ThreadId) => members.some((node) => node.id === id && !isOpen(node));
  return stuckProblem(
    members,
    members.flatMap((node) => {
      const patch = patches.get(node.id);
      if (patch === undefined) return [];
      const handOvers = handOversAfter(node, patch);
      return [{ ...node, ...linksAfter(node, patch, isFinished), handOvers }];
    }),
  );
}

export type NewPlace = {
  readonly id: ThreadId;
  readonly title: string;
  readonly waits: readonly ThreadId[];
  /** Those of `waits` it only needs one thing from. They say nothing about its place. */
  readonly handOvers?: readonly ThreadId[];
  /** Only old split cards have these: siblings it goes on from without waiting for them. */
  readonly continues?: readonly ThreadId[];
  /** A sibling among `waits` or `continues`. Absent: the one furthest down. Null: none. */
  readonly after?: ThreadId | null;
  /** It takes the place of this sibling, which then comes after it. */
  readonly before?: ThreadId;
};

export type PlannedPlace = Pick<ThreadRecord, "id" | "afterId" | "startedEarly" | "dependsOn"> &
  Pick<NewPlace, "before">;

/** How many nodes are above it in its line. */
function depthOf(node: Placed, byId: ReadonlyMap<ThreadId, Placed>): number {
  const passed = new Set([node.id]);
  for (let { afterId } = node; afterId !== null && !passed.has(afterId);) {
    passed.add(afterId);
    afterId = byId.get(afterId)?.afterId ?? null;
  }
  return passed.size;
}

/**
 * The places of new nodes below one parent. Each comes after the ones in the list it names. Create
 * each with its {@link placeFields}, then {@link pushDown}.
 */
export function planPlaces({
  members,
  parentId,
  nodes,
}: {
  /** Every node of the tree. */
  readonly members: readonly ThreadRecord[];
  readonly parentId: ThreadId;
  readonly nodes: readonly NewPlace[];
}): Found<readonly PlannedPlace[]> {
  const byId = new Map<ThreadId, Placed>(members.map((node) => [node.id, node]));
  const changed = new Set<ThreadId>();
  const set = (node: Placed) => {
    byId.set(node.id, node);
    changed.add(node.id);
  };
  let number = members.reduce((max, node) => Math.max(max, node.number), 0);
  const planned: PlannedPlace[] = [];

  for (const node of nodes) {
    const { id, title, waits, handOvers = [], continues = [], after, before } = node;
    const target = before === undefined ? undefined : byId.get(before);
    if (before !== undefined && (target === undefined || target.parentId !== parentId)) {
      return { ok: false, error: `"${title}": \`before\` takes a node with the same lead.` };
    }
    if (target !== undefined && target.lifecycle !== "draft") {
      return {
        ok: false,
        error: `"${title}": ${idAndTitle(target)} already started, so nothing can go before it.`,
      };
    }

    const siblings = [...new Set([...waits, ...continues])]
      .filter((link) => link === after || !handOvers.includes(link))
      .flatMap((link) => byId.get(link) ?? [])
      .filter((sibling) => sibling.parentId === parentId);
    const [furthest] = siblings
      .map((sibling) => ({ sibling, depth: depthOf(sibling, byId) }))
      .toSorted((a, b) => b.depth - a.depth || b.sibling.number - a.sibling.number);
    const above =
      target !== undefined
        ? target.afterId
        : after === null
          ? null
          : ((siblings.find((each) => each.id === after) ?? furthest?.sibling)?.id ?? null);
    const aboveNode = above === null ? undefined : byId.get(above);
    const startedEarly =
      target !== undefined
        ? target.startedEarly && (above === null || !waits.includes(above))
        : aboveNode !== undefined && isOpen(aboveNode) && !waits.includes(aboveNode.id);
    // The work and the report of a finished node still reach the node that goes on from it. A wait
    // for a dropped one would pause it.
    const finished = continues.filter((link) => byId.get(link)?.lifecycle === "completed");
    const held = above === null || startedEarly ? [] : [above];
    const dependsOn = [...new Set([...held, ...waits, ...finished])].filter(
      (link) => link !== above || !startedEarly,
    );

    number += 1;
    const place = { id, afterId: above, startedEarly, dependsOn };
    set({
      ...place,
      handOvers: Object.fromEntries(handOvers.map((link) => [link, "open"] as const)),
      title,
      number,
      parentId,
      lifecycle: "draft",
      archived: false,
    });
    if (target !== undefined) {
      const kept = target.dependsOn.filter((link) => link !== target.afterId && link !== id);
      set({ ...target, afterId: id, startedEarly: false, dependsOn: [id, ...kept] });
    }
    planned.push({ ...place, ...(before === undefined ? {} : { before }) });
  }

  const problem = stuckProblem(
    members,
    [...changed].flatMap((id) => byId.get(id) ?? []),
  );
  return problem === undefined ? { ok: true, value: planned } : { ok: false, error: problem };
}

/** The fields of a new record that say where it is. */
export const placeFields = ({ id, afterId, startedEarly, dependsOn }: PlannedPlace) => ({
  id,
  afterId,
  startedEarly,
  dependsOn,
});

/** Puts the node a new one was inserted before after it. Run it once the new one is written. */
export function pushDown(
  records: Pick<ThreadRecords, "updateThread">,
  { id, before }: PlannedPlace,
): void {
  if (before !== undefined) records.updateThread({ id: before, patch: { afterId: id } });
}
