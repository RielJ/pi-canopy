/** A tree as the edit tools see it from the node that calls: only the nodes below it. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { findNode, idAndTitle, nodeByRef } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { isOpen, stateName } from "./child-state";
import { openWaits } from "./paused";

export type Found<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

export interface Subtree {
  readonly editor: ThreadRecord;
  /** Every thread of the tree, in the order they were proposed. */
  readonly members: readonly ThreadRecord[];
  /** Any node of the tree, by ID, number or title. The editor's own children win a shared title. */
  find(ref: string): ThreadRecord | undefined;
  /** A node strictly below the editor, by ID, number or unique title. */
  below(ref: string): Found<ThreadRecord>;
  /** `below`, or the editor itself. */
  at(ref: string): Found<ThreadRecord>;
  /** True when `id` is `ancestorId` or below it. */
  isWithin(id: ThreadId, ancestorId: ThreadId): boolean;
  /** IDs and quoted titles, for messages. */
  titles(ids: readonly ThreadId[]): string;
  /** Open siblings it waits on, and open siblings that wait on it. */
  links(thread: ThreadRecord): {
    readonly waitsOn: readonly ThreadId[];
    readonly waitedOnBy: readonly ThreadId[];
  };
}

/** True when `id` is `ancestorId` or below it. */
export function isWithin({
  records,
  id,
  ancestorId,
}: {
  readonly records: Pick<ThreadRecords, "getThread">;
  readonly id: ThreadId;
  readonly ancestorId: ThreadId;
}): boolean {
  for (let at: ThreadId | null = id; at !== null;) {
    if (at === ancestorId) return true;
    at = records.getThread(at)?.parentId ?? null;
  }
  return false;
}

export type OpenTarget = { readonly tree: Subtree; readonly target: ThreadRecord };

/** The open node an edit names; a done or dropped one cannot change. */
export function openTarget({
  records,
  editorId,
  ref,
}: {
  readonly records: Pick<ThreadRecords, "getThread" | "listThreads">;
  readonly editorId: ThreadId;
  readonly ref: string;
}): Found<OpenTarget> {
  const tree = readSubtree({ records, editorId });
  if (!tree.ok) return tree;
  const target = tree.value.below(ref);
  if (!target.ok) return target;
  if (!isOpen(target.value)) {
    return {
      ok: false,
      error: `${idAndTitle(target.value)} is already ${stateName(target.value)}; it cannot change.`,
    };
  }
  return { ok: true, value: { tree: tree.value, target: target.value } };
}

export function readSubtree({
  records,
  editorId,
}: {
  readonly records: Pick<ThreadRecords, "getThread" | "listThreads">;
  readonly editorId: ThreadId;
}): Found<Subtree> {
  const editor = records.getThread(editorId);
  if (editor === undefined) return { ok: false, error: "This node has no record." };
  const members = records
    .listThreads({ treeId: editor.treeId, archived: true })
    .toSorted((a, b) => a.order - b.order);
  const byId = new Map(members.map((thread) => [thread.id, thread]));
  const openIds = new Set(members.filter(isOpen).map((thread) => thread.id));

  const isWithin = (id: ThreadId, ancestorId: ThreadId): boolean => {
    for (let at = byId.get(id); at !== undefined;) {
      if (at.id === ancestorId) return true;
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
    return false;
  };

  const below = (ref: string): Found<ThreadRecord> => {
    const inside = members.filter(
      (thread) => thread.id !== editor.id && isWithin(thread.id, editor.id),
    );
    const found = findNode(inside, ref);
    switch (found.kind) {
      case "found":
        return { ok: true, value: found.node };
      case "many":
        return {
          ok: false,
          error: `More than one node below you is titled "${ref}"; use its ID from list_nodes.`,
        };
      case "none":
        return {
          ok: false,
          error: `No node below you is "${ref}". Call list_nodes for the IDs.`,
        };
      default: {
        const _exhaustive: never = found;
        return _exhaustive;
      }
    }
  };

  return {
    ok: true,
    value: {
      editor,
      members,
      find(ref) {
        const byRef = nodeByRef(members, ref);
        if (byRef !== undefined) return byRef;
        const mine = members.filter((node) => node.parentId === editor.id);
        for (const nodes of [mine, members]) {
          const found = findNode(nodes, ref);
          if (found.kind === "found") return found.node;
        }
        return undefined;
      },
      below,
      at(ref) {
        return nodeByRef([editor], ref) !== undefined || ref === editor.title
          ? { ok: true, value: editor }
          : below(ref);
      },
      isWithin,
      titles: (ids) =>
        ids
          .map((id) => {
            const node = byId.get(id);
            return node === undefined ? `"${id}"` : idAndTitle(node);
          })
          .join(", "),
      links: (thread) => ({
        waitsOn: openWaits(thread, byId).map(({ id }) => id),
        waitedOnBy: members
          .filter((other) => openIds.has(other.id) && other.dependsOn.includes(thread.id))
          .map((other) => other.id),
      }),
    },
  };
}
