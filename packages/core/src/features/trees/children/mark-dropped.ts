/**
 * Drops nodes, and does what was chosen with the nodes after them (D1). Shared by `remove_node`, the
 * user's drop and delete.
 *
 * - The nodes after a dropped one take over what it still waited for, so a drop never lets one start
 *   before that work is there (D2). A node with any other wait for it is paused (`paused.ts`).
 * - The wait on the dropped node stays in the record. It holds again when the user reopens it.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { AfterDrop } from "@pi-canopy/shared/threads/thread-requests";
import { idAndTitle } from "../messages/node-texts";
import type { ThreadPatch, ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { isOpen, waitState } from "./child-state";
import { byThreadId, type Members, pausedBy, tellPaused } from "./paused";
import { patchProblem } from "./placement";

type Records = Pick<ThreadRecords, "listThreads" | "updateThread">;

/** A draft, or a dropped draft, which the user can reopen. */
const canWait = ({ lifecycle, sessionId }: ThreadRecord): boolean =>
  lifecycle === "draft" || (lifecycle === "dropped" && sessionId === null);

export type Dropped = {
  /** Every node that is dropped now, the ones after the target included. */
  readonly nodes: readonly ThreadRecord[];
  /** With `drop`: the nodes after them that stay, because work in them has started. */
  readonly kept: readonly ThreadRecord[];
  /** The nodes this drop paused. */
  readonly paused: readonly ThreadRecord[];
  /** The tree as it is now. */
  readonly members: Members;
};

/** The nodes after the target that go too, with all below them, and those that stay. */
function linesAfter(
  members: readonly ThreadRecord[],
  targetId: ThreadId,
): Pick<Dropped, "nodes" | "kept"> {
  const nodes: ThreadRecord[] = [];
  const kept: ThreadRecord[] = [];
  const seen = new Set([targetId]);
  const within = (id: ThreadId): ThreadRecord[] =>
    members
      .filter((node) => node.parentId === id && isOpen(node))
      .flatMap((node) => [node, ...within(node.id)]);
  const line = [targetId];
  for (let above = line.pop(); above !== undefined; above = line.pop()) {
    for (const node of members) {
      if (node.afterId !== above || !isOpen(node) || seen.has(node.id)) continue;
      seen.add(node.id);
      const whole = [node, ...within(node.id)];
      if (whole.some(({ lifecycle }) => lifecycle === "active")) {
        kept.push(node);
        continue;
      }
      nodes.push(...whole);
      line.push(node.id);
    }
  }
  return { nodes, kept };
}

/** A wait that passes from one node to another. */
type Passed = { readonly need: string | undefined; readonly kind: "all" | "one" };

/** Adds the wait of `from` for `id`. With another one there, the longer wait and the first need stay. */
function pass(waits: Map<ThreadId, Passed>, from: ThreadRecord, id: ThreadId): void {
  const other = waits.get(id);
  const isAll = from.handOvers[id] === undefined || other?.kind === "all";
  waits.set(id, { need: other?.need ?? from.needs[id], kind: isAll ? "all" : "one" });
}

/** Whether `waiter` waits for `id` itself, and at least as long as `from` does. */
const waitsAsLong = (waiter: ThreadRecord, from: ThreadRecord, id: ThreadId): boolean =>
  waiter.dependsOn.includes(id) &&
  (waiter.handOvers[id] === undefined || from.handOvers[id] !== undefined);

/** A deleted node takes the waits for it along, so whatever waited for it takes over its open ones. */
function behindDeleted(waiter: ThreadRecord, members: Members, gone: ReadonlySet<ThreadId>) {
  const waits = new Map<ThreadId, Passed>();
  const seen = new Set<ThreadId>([waiter.id]);
  const stack = waiter.dependsOn.filter((id) => gone.has(id));
  for (let at = stack.pop(); at !== undefined; at = stack.pop()) {
    if (seen.has(at)) continue;
    seen.add(at);
    const node = members.get(at);
    if (node === undefined) continue;
    for (const id of node.dependsOn) {
      const dep = members.get(id);
      if (gone.has(id)) stack.push(id);
      else if (
        dep !== undefined &&
        waitState(node, dep) === "open" &&
        !waitsAsLong(waiter, node, id)
      ) {
        pass(waits, node, id);
      }
    }
  }
  waits.delete(waiter.id);
  return waits;
}

/** What a node after a dropped one takes over, with the reasons. */
function inherited(waiter: ThreadRecord, members: Members, gone: ReadonlySet<ThreadId>) {
  const waits = new Map<ThreadId, Passed>();
  const seen = new Set<ThreadId>();
  // What it waits for, itself or through the nodes that this drop takes together.
  const held = new Set(waiter.dependsOn);
  for (let at = waiter.startedEarly ? null : waiter.afterId; at !== null && !seen.has(at);) {
    seen.add(at);
    const above = members.get(at);
    if (above?.lifecycle !== "dropped") break;
    // An older drop passed its waits on already, and its lead can have removed them since.
    const passed = gone.has(at) && held.has(at) ? above.dependsOn : [];
    for (const id of passed) {
      held.add(id);
      const dep = members.get(id);
      if (dep === undefined || id === waiter.id || waitsAsLong(waiter, above, id)) continue;
      const isPlace = id === above.afterId;
      const state = waitState(above, dep);
      // What paused it pauses the node after it too.
      if (state === "open" || (state === "lost" && !isPlace)) pass(waits, above, id);
    }
    at = above.startedEarly ? null : above.afterId;
  }
  return waits;
}

/**
 * Drops `within`, the target with every open node below it, and handles what waited for them. Runs
 * inside a batch, before anything starts.
 */
export function markDropped(
  records: Records,
  {
    target,
    within,
    after = "stay",
    isDeleted = false,
  }: {
    readonly target: ThreadRecord;
    readonly within: readonly ThreadRecord[];
    readonly after?: AfterDrop | undefined;
    /** Their records go right after this. */
    readonly isDeleted?: boolean | undefined;
  },
): Dropped {
  const list = () => records.listThreads({ treeId: target.treeId, archived: true });
  const before = list();
  const line = after === "drop" ? linesAfter(before, target.id) : { nodes: [], kept: [] };
  const nodes = [...new Map([...within, ...line.nodes].map((node) => [node.id, node])).values()];
  const gone = new Set(nodes.map(({ id }) => id));
  const wasPaused = new Set(
    before.filter((node) => pausedBy(node, byThreadId(before)).length > 0).map(({ id }) => id),
  );
  for (const id of gone) records.updateThread({ id, patch: { lifecycle: "dropped" } });

  const members = byThreadId(list());
  for (const waiter of members.values()) {
    if (!canWait(waiter)) continue;
    const isMovedUp =
      after === "up" &&
      waiter.afterId === target.id &&
      waiter.lifecycle === "draft" &&
      // Below that one it would wait until all of it is done, and that can be for ever.
      (target.afterId === null || waiter.handOvers[target.afterId] === undefined);
    const waits = (isDeleted ? behindDeleted : inherited)(waiter, members, gone);
    if (waits.size === 0 && !isMovedUp) continue;
    const place = ((): Required<Pick<ThreadPatch, "afterId" | "startedEarly">> => {
      const { afterId, startedEarly } = isMovedUp ? target : waiter;
      return {
        afterId,
        startedEarly:
          afterId !== null &&
          (startedEarly || waiter.startedEarly) &&
          // It asked for that one itself.
          !(isMovedUp && waiter.dependsOn.includes(afterId)),
      };
    })();
    const patchWith = (added: readonly ThreadId[]): ThreadPatch => ({
      ...place,
      dependsOn: [
        ...(place.afterId === null || place.startedEarly ? [] : [place.afterId]),
        ...waiter.dependsOn.filter((id) => !(isMovedUp && id === target.id)),
        ...added,
      ],
      needs: Object.fromEntries(
        added.flatMap((id) => {
          const need = waiter.needs[id] ?? waits.get(id)?.need;
          return need === undefined ? [] : [[id, need] as const];
        }),
      ),
      waitKinds: Object.fromEntries(added.map((id) => [id, waits.get(id)?.kind ?? "all"] as const)),
    });
    // Only what a started node waited for before can make a loop, when that one was reopened.
    const added: ThreadId[] = [];
    for (const id of waits.keys()) {
      const patch = patchWith([...added, id]);
      if (patchProblem([...members.values()], new Map([[waiter.id, patch]])) === undefined) {
        added.push(id);
      }
    }
    records.updateThread({ id: waiter.id, patch: patchWith(added) });
  }

  const now = byThreadId(list());
  const paused = isDeleted
    ? []
    : [...now.values()].filter((node) => !wasPaused.has(node.id) && pausedBy(node, now).length > 0);
  return { nodes, kept: line.kept, paused, members: now };
}

/** Posts one message to each lead of paused nodes, except the one that reads about them anyway. */
export function tellPausedLeads(
  outbox: Pick<NodeOutbox, "post">,
  {
    dropped: { paused, members },
    target,
    readerId,
    key,
  }: {
    readonly dropped: Dropped;
    readonly target: ThreadRecord;
    /** Gets the text this returns. */
    readonly readerId: ThreadId;
    /** Unique per drop. */
    readonly key: string;
  },
): string | undefined {
  const why = `${idAndTitle(target)} was dropped.`;
  return tellPaused(outbox, { paused, members, why, readerId, key });
}
