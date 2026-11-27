/**
 * What a Close covers: the target root HEAD, a feature's driver, and every thread of the tree.
 *
 * A tree is a root HEAD and its subtree (every thread whose `rootId` is the HEAD). A feature root's
 * tree also holds its driver (`featureOf`), which lives under the Improve root, and the driver's
 * subtree. Close and Reopen accept the driver's id and resolve it to the feature root.
 */
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import { isLive } from "@/features/threads/views/views";

export type TreeProjection = Pick<ThreadProjection, "thread" | "threads" | "runtime">;

export type Tree = {
  readonly root: ProjectedThread;
  /** The live driver of a feature root; undefined for a plain root. */
  readonly driver: ProjectedThread | undefined;
  /** Every live thread of the tree: the root's subtree, then the driver and its subtree. */
  readonly members: readonly ProjectedThread[];
};

export type TreeLookup =
  | { readonly kind: "ok"; readonly tree: Tree }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "conflict"; readonly message: string };

export const IMPROVE_ROOT_REFUSED = "The Improve root cannot be closed.";
export const NOT_A_TREE = "Only a root, or a feature's driver, closes a tree.";

/** Whether `thread` is `ancestorId` or under it. */
function isUnder(
  projection: Pick<ThreadProjection, "thread">,
  thread: ProjectedThread,
  ancestorId: string,
): boolean {
  const seen = new Set<string>();
  let current: ProjectedThread | undefined = thread;
  while (current !== undefined && !seen.has(current.id)) {
    if (current.id === ancestorId) return true;
    seen.add(current.id);
    current = current.doc.parentId === null ? undefined : projection.thread(current.doc.parentId);
  }
  return false;
}

/** The root HEAD `targetId` names: itself, or the feature root of a driver. */
function rootOf(
  projection: Pick<ThreadProjection, "thread">,
  target: ProjectedThread,
): ProjectedThread | undefined {
  if (target.doc.kind === "head") return target;
  const rootId = target.doc.featureRootId;
  const root = rootId === undefined ? undefined : projection.thread(rootId);
  if (root === undefined || !isLive(root) || root.doc.featureOf !== target.id) return undefined;
  return root;
}

/** The tree `targetId` names (a root HEAD or a feature's driver), with its live members. */
export function treeOf(projection: TreeProjection, targetId: string): TreeLookup {
  const target = projection.thread(targetId);
  if (target === undefined || !isLive(target)) {
    return { kind: "not_found", message: `No thread ${targetId}` };
  }
  const root = rootOf(projection, target);
  if (root === undefined) return { kind: "conflict", message: NOT_A_TREE };
  if (root.doc.system === "improve") return { kind: "conflict", message: IMPROVE_ROOT_REFUSED };
  const driverId = root.doc.featureOf;
  const found = driverId === undefined ? undefined : projection.thread(driverId);
  const driver = found !== undefined && isLive(found) ? found : undefined;
  const live = projection.threads().filter(isLive);
  const members = [
    ...live.filter((thread) => thread.doc.rootId === root.id),
    ...(driver === undefined
      ? []
      : live.filter((thread) => isUnder(projection, thread, driver.id))),
  ];
  return { kind: "ok", tree: { root, driver, members } };
}

/** The members that run or wait in the build queue, in id order: they block Close. */
export function busyMembers(projection: TreeProjection, tree: Tree): LiveThreadRef[] {
  const refs: LiveThreadRef[] = [];
  for (const thread of tree.members) {
    const runtime = projection.runtime(thread.id);
    const reason =
      runtime.run === "active" ? "running" : runtime.queuePosition !== null ? "queued" : null;
    if (reason === null) continue;
    refs.push({ id: thread.id, rootId: thread.doc.rootId, title: thread.doc.title, reason });
  }
  return refs.sort((a, b) => Number(a.id) - Number(b.id));
}
