/**
 * Option1-rewrite slice 39f: the pi trees a driver launched, as the driver's roster, section and
 * `send` see them. A driver's message to one of their HEADs is a `prompt` in the outbox: it starts
 * the HEAD's turn when the HEAD is idle and is steered in when it runs, as a thread driver's
 * message wakes or steers a thread HEAD.
 */
import type { PiDriverTrees, PiHeadRef } from "@/features/feature-roots/driver-trees";
import type { TreeStore } from "@/features/engine/ports/tree-store";
import type { NodeRow, TreeRows } from "../tree-rows";

export interface PiDriverTreeReaders {
  /** The driver that launched the tree rooted at `rootId`; undefined when none did. */
  readonly driverOf: (rootId: string) => string | undefined;
  readonly merged: (rootId: string) => boolean;
  readonly closed: (rootId: string) => boolean;
}

export function createPiDriverTrees({
  rows,
  store,
  readers,
}: {
  rows: Pick<TreeRows, "trees" | "nodes" | "node">;
  store: Pick<TreeStore, "transact">;
  readers: PiDriverTreeReaders;
}): PiDriverTrees {
  function ref(head: NodeRow): PiHeadRef {
    const ended = readers.merged(head.id)
      ? "merged"
      : readers.closed(head.id)
        ? "closed"
        : undefined;
    return { id: head.id, title: head.title, ...(ended === undefined ? {} : { ended }) };
  }
  return {
    headsOf(driverId) {
      const heads: PiHeadRef[] = [];
      for (const tree of rows.trees()) {
        if (tree.archived) continue;
        const head = rows.nodes(tree.id)[0];
        if (head !== undefined && readers.driverOf(head.id) === driverId) heads.push(ref(head));
      }
      return heads;
    },
    head(id) {
      const head = rows.node(id);
      if (head === undefined || head.parentId !== undefined) return undefined;
      const driverId = readers.driverOf(head.id);
      return driverId === undefined ? undefined : { ...ref(head), driverId };
    },
    async deliver({ headId, requestId, text }) {
      await store.transact((tx) =>
        tx.send({ nodeId: headId, requestId, kind: "prompt", text, whenBusy: "steer" }),
      );
    },
  };
}
