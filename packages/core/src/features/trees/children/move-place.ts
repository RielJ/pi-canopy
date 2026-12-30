/**
 * Moves a node that has not started to another place below the same lead (P3, P4). Shared by the
 * lead's `move_node` and the user's `POST /threads/:id/place`.
 *
 * - The nodes after it move along, unless `only` is set: then they close the gap it leaves.
 * - It waits for the node it now comes after instead of the old one. Its other waits stay, and so
 *   does every ID.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { idAndTitle } from "../messages/node-texts";
import type { ThreadPatch, ThreadRecord, ThreadRecords } from "../records/thread-records";
import { isOpen } from "./child-state";
import { patchProblem } from "./placement";
import type { Found } from "./subtree";

/** Right after a node with the same lead (null: after none), or right before one. */
export type NewSpot = { readonly afterId: ThreadId | null } | { readonly beforeId: ThreadId };

export type Move = {
  readonly targetId: ThreadId;
  readonly to: NewSpot;
  /** The nodes after it stay where they are. */
  readonly only: boolean;
};

const refuse = (error: string) => ({ ok: false, error }) as const;

/** The patches of a move, or why it cannot be made. Writes nothing. */
function planMove(
  members: readonly ThreadRecord[],
  { targetId, to, only }: Move,
): Found<ReadonlyMap<ThreadId, ThreadPatch>> {
  const byId = new Map(members.map((node) => [node.id, node]));
  const target = byId.get(targetId);
  if (target === undefined) return refuse(`No node ${targetId} in this tree.`);
  const name = idAndTitle(target);
  if (target.lifecycle !== "draft") {
    return refuse(`${name} already started, so it cannot move.`);
  }
  const besideId = "beforeId" in to ? to.beforeId : to.afterId;
  const beside = besideId === null ? undefined : byId.get(besideId);
  if (besideId !== null) {
    if (beside === undefined) return refuse(`No node ${besideId} in this tree.`);
    if (beside.id === target.id) return refuse(`${name} cannot move next to itself.`);
    if (beside.parentId !== target.parentId) {
      return refuse(
        `${name} and ${idAndTitle(beside)} have different leads, and a node cannot change its ` +
          "lead. Drop the node and add a new one below the other lead.",
      );
    }
    // The waits of a dropped node do not hold what comes after it, so the target could start at once.
    if ("afterId" in to && beside.lifecycle === "dropped") {
      return refuse(`${idAndTitle(beside)} is dropped, so nothing can move after it.`);
    }
    if ("beforeId" in to && beside.lifecycle !== "draft") {
      return refuse(`${idAndTitle(beside)} already started, so nothing can go before it.`);
    }
  }

  /** What each changed node comes after now, and whether it no longer waits for it. */
  const places = new Map<ThreadId, Required<Pick<ThreadPatch, "afterId" | "startedEarly">>>();
  const placeOf = (node: ThreadRecord) => places.get(node.id) ?? node;
  if (only) {
    const { afterId } = target;
    const above = afterId === null ? undefined : byId.get(afterId);
    const isAboveOpen = above !== undefined && isOpen(above);
    for (const node of members.filter((each) => each.afterId === target.id)) {
      const startedEarly =
        afterId !== null &&
        (node.startedEarly || target.startedEarly || (node.lifecycle !== "draft" && isAboveOpen));
      places.set(node.id, { afterId, startedEarly });
    }
  }
  if ("beforeId" in to && beside !== undefined) {
    const { afterId, startedEarly } = placeOf(beside);
    if (afterId !== target.id) places.set(target.id, { afterId, startedEarly });
    places.set(beside.id, { afterId: target.id, startedEarly: false });
  } else {
    places.set(target.id, { afterId: besideId, startedEarly: false });
  }

  const patches = new Map(
    [...places].filter(([id, place]) => place.afterId !== byId.get(id)?.afterId),
  );
  if (patches.size === 0) return refuse(`${name} is already there.`);

  const passed = new Set<ThreadId>();
  for (let at = patches.get(target.id)?.afterId ?? null; at !== null && !passed.has(at);) {
    passed.add(at);
    if (at === target.id) {
      return refuse(
        `${name} cannot move behind a node that comes after it, because those nodes move along. ` +
          "Move it alone to leave them where they are.",
      );
    }
    const node = byId.get(at);
    at = node === undefined ? null : placeOf(node).afterId;
  }
  const problem = patchProblem(members, patches);
  return problem === undefined ? { ok: true, value: patches } : refuse(problem);
}

/** Checks a move and writes it in one step. The value says where the node is. Kick the tree after. */
export function moveNode(
  records: Pick<ThreadRecords, "batch" | "getThread" | "listThreads" | "updateThread">,
  move: Move,
): Found<string> {
  return records.batch(() => {
    const before = records.getThread(move.targetId);
    if (before === undefined) return refuse(`No node ${move.targetId}.`);
    const { treeId } = before;
    const plan = planMove(records.listThreads({ treeId, archived: true }), move);
    if (!plan.ok) return plan;
    for (const [id, patch] of plan.value) records.updateThread({ id, patch });

    const target = records.getThread(move.targetId);
    if (target === undefined) return refuse(`No node ${move.targetId}.`);
    const above = target.afterId === null ? undefined : records.getThread(target.afterId);
    const place = above === undefined ? "after no other node" : `after ${idAndTitle(above)}`;
    // Also a wait it had before it came after that node: the caller may want it back.
    const old = before.dependsOn
      .filter((id) => !target.dependsOn.includes(id))
      .flatMap((id) => records.getThread(id) ?? [])
      .filter(isOpen)
      .map((node) => ` It no longer waits for ${idAndTitle(node)}.`);
    return { ok: true, value: `${idAndTitle(target)} now comes ${place}.${old.join("")}` };
  });
}
