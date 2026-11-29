/**
 * Tree edits: which nodes the HEAD or a sub-head of a HEAD-led feature may list, remove, move and
 * update. Pure over the projection; `tree-edit.ts` does the writes.
 *
 * - The editor is the HEAD (whole tree) or a Discuss node below it (its own subtree).
 * - It edits nodes strictly below it that are neither Done nor dropped.
 * - A move keeps the node inside the editor's subtree and never under itself.
 */
import { leadsTree, threadRole } from "@pi-canopy/shared/threads/thread-role";
import type { ProjectedThread, ThreadProjection } from "../views/projection";

export type TreeView = Pick<ThreadProjection, "thread" | "threads">;

export type Scoped<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

const THREAD_LINK = "thread:";

function live(thread: ProjectedThread | undefined): ProjectedThread | undefined {
  return thread === undefined || thread.doc.deletedAt !== undefined ? undefined : thread;
}

/** Live children of `parentId`, oldest first. */
export function childrenOf(view: TreeView, parentId: string): ProjectedThread[] {
  return view
    .threads()
    .filter((thread) => thread.doc.parentId === parentId && thread.doc.deletedAt === undefined)
    .sort((a, b) => a.doc.createdAt - b.doc.createdAt);
}

/** Every live node below `rootId`, parents before their children. */
export function descendantsOf(view: TreeView, rootId: string): ProjectedThread[] {
  const out: ProjectedThread[] = [];
  const visit = (id: string): void => {
    for (const child of childrenOf(view, id)) {
      out.push(child);
      visit(child.id);
    }
  };
  visit(rootId);
  return out;
}

/** The editor, when `threadId` may edit the tree below it: a HEAD-led feature's HEAD or sub-head. */
export function treeEditor(view: TreeView, threadId: string): Scoped<ProjectedThread> {
  const editor = live(view.thread(threadId));
  if (editor === undefined) return { ok: false, message: "No such thread" };
  // Tree-roles FR-RL1: the HEAD and sub-heads edit; helpers and Build nodes ask their lead.
  const role = threadRole(editor.doc, (id) => view.thread(id)?.doc);
  if (leadsTree(role)) return { ok: true, value: editor };
  if (role === "feature_build") {
    return { ok: false, message: "Build nodes do not edit the tree; ask your parent." };
  }
  return {
    ok: false,
    message: "Only the HEAD of a feature and its sub-heads edit the tree.",
  };
}

/**
 * The node `ref` names among `candidates`: `thread:<id>`, the full id, or a unique id prefix
 * (short ids are prefixes).
 */
export function resolveRef(
  candidates: readonly ProjectedThread[],
  ref: string,
): Scoped<ProjectedThread> {
  const bare = ref.startsWith(THREAD_LINK) ? ref.slice(THREAD_LINK.length) : ref;
  const exact = candidates.find((thread) => thread.id === bare);
  if (exact !== undefined) return { ok: true, value: exact };
  const matches = candidates.filter((thread) => thread.id.startsWith(bare));
  const [only] = matches;
  if (matches.length === 1 && only !== undefined) return { ok: true, value: only };
  return {
    ok: false,
    message:
      matches.length === 0
        ? `${ref} is not a node below you. Call list_nodes for the ids.`
        : `${ref} matches more than one node. Use its full id from list_nodes.`,
  };
}

/** Why `node` cannot be edited, or null when it can. */
export function editRefusal(node: ProjectedThread): string | null {
  if (node.doc.lifecycle === "completed") {
    return `"${node.doc.title}" is Done; Done nodes are not edited. Judge it with reopen_child.`;
  }
  if (node.doc.lifecycle === "dropped") return `"${node.doc.title}" is already removed.`;
  return null;
}

/** A node strictly below the editor that may be edited. */
export function editableNode(
  view: TreeView,
  editor: ProjectedThread,
  ref: string,
): Scoped<ProjectedThread> {
  const node = resolveRef(descendantsOf(view, editor.id), ref);
  if (!node.ok) return node;
  const refusal = editRefusal(node.value);
  return refusal === null ? node : { ok: false, message: refusal };
}

/** The new parent for `node`: the editor or a live, unsettled node of its subtree outside `node`'s. */
export function moveTarget(
  view: TreeView,
  editor: ProjectedThread,
  node: ProjectedThread,
  ref: string,
): Scoped<ProjectedThread> {
  if (node.doc.kind === "fork") {
    return {
      ok: false,
      message: `"${node.doc.title}" was forked from its parent's conversation and cannot move.`,
    };
  }
  const target = resolveRef([editor, ...descendantsOf(view, editor.id)], ref);
  if (!target.ok) return target;
  const parent = target.value;
  if (parent.id === node.id || descendantsOf(view, node.id).some(({ id }) => id === parent.id)) {
    return { ok: false, message: `"${node.doc.title}" cannot move under itself.` };
  }
  if (parent.id !== editor.id) {
    const refusal = editRefusal(parent);
    if (refusal !== null) return { ok: false, message: refusal };
  }
  return target;
}
