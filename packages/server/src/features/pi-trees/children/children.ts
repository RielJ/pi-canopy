/**
 * Child nodes of a pi tree (option1-rewrite.md slice 31). A child's row lives in `nodes`; what it
 * was asked to do and where it stands lives in a `pi.child` document scoped to its tree, so the
 * row, the document and the prompt that starts the child commit in one transaction.
 *
 * - A child starts when everything it depends on is done, and only while fewer than the wave cap
 *   of the tree's children run (SP3: 6 sessions per host, first edits ~2 s apart). The rest wait.
 * - Settling a child starts what it unblocked, and nothing further: a node behind a node behind it
 *   waits for that node to finish (non-cascading).
 * - A child's dependencies are its siblings only, so a cycle can form only inside one call, which
 *   `propose_children` rejects before writing anything.
 */
import { z } from "zod";
import {
  docKind,
  type DocKey,
  type NodeRecord,
  type StoredEntry,
  type TreeReader,
  type TreeTx,
} from "@/features/engine/ports/tree-store";

/** Children of one tree that may run at once (SP3). */
export const WAVE_CAP = 6;

/**
 * - `parked`: started, then held on a card past the hold (plan D3). Its session is closed, so it
 *   frees its wave slot until the answer resumes it.
 * - `dropped`: removed with `remove_node`. Like `done`, it holds nothing up and never starts.
 */
export const CHILD_STATES = ["waiting", "started", "parked", "done", "dropped"] as const;
export type ChildState = (typeof CHILD_STATES)[number];

/** A child that will not run again: done or dropped. */
export function isSettled(state: ChildState): boolean {
  return state === "done" || state === "dropped";
}

export const PiChildSchema = z.object({
  parentId: z.string().min(1),
  title: z.string().min(1),
  brief: z.string().min(1),
  /** Sibling node ids that must be done first. */
  dependsOn: z.array(z.string().min(1)),
  state: z.enum(CHILD_STATES),
  /** Creation order in the tree, so children start in the order they were proposed. */
  order: z.int().min(0),
  /** Repo path prefixes `propose_children` gave the child to change. */
  owns: z.array(z.string().min(1)).optional(),
  /** Repo paths `update_node` added to what the child owns. */
  ownsGranted: z.array(z.string().min(1)).optional(),
});
export type PiChild = z.infer<typeof PiChildSchema>;

/** Scope: the tree's root node id. Key: the child's node id. */
export const PiChildDocs = docKind("pi.child", PiChildSchema);

export function childKey(treeId: string, nodeId: string): DocKey {
  return { scope: treeId, key: nodeId };
}

/** The outbox request id of the prompt that starts a child; one per child. */
export function childStartRequestId(nodeId: string): string {
  return `child-start:${nodeId}`;
}

/** True when `remove_node` dropped the node: it never runs again and takes no messages. */
export async function isDropped(reader: TreeReader, node: NodeRecord): Promise<boolean> {
  return (await reader.read(PiChildDocs, childKey(node.treeId, node.id)))?.state === "dropped";
}

/** The tree's children in creation order. */
export async function childrenOf(tx: TreeTx, treeId: string): Promise<StoredEntry<PiChild>[]> {
  return (await tx.list(PiChildDocs, treeId)).toSorted((a, b) => a.value.order - b.value.order);
}

/** A settled dependency, or one no longer in the tree, holds nothing up. */
function isReady(child: PiChild, states: ReadonlyMap<string, ChildState>): boolean {
  return child.dependsOn.every((dep) => isSettled(states.get(dep) ?? "done"));
}

/**
 * Starts waiting children whose dependencies are all done, oldest first, while fewer than `cap`
 * run. Returns the ids it started.
 */
export async function startReady(tx: TreeTx, treeId: string, cap = WAVE_CAP): Promise<string[]> {
  const children = await childrenOf(tx, treeId);
  const states = new Map(children.map((child) => [child.key, child.value.state]));
  let running = children.filter((child) => child.value.state === "started").length;
  const started: string[] = [];
  for (const { key, value } of children) {
    if (running >= cap) break;
    if (value.state !== "waiting" || !isReady(value, states)) continue;
    await tx.put(PiChildDocs, childKey(treeId, key), { ...value, state: "started" });
    await tx.send({
      nodeId: key,
      requestId: childStartRequestId(key),
      kind: "prompt",
      text: value.brief,
    });
    running += 1;
    started.push(key);
  }
  return started;
}

/**
 * A started child parked on a card: frees its wave slot and starts the next ready children.
 * Returns the ids it started; nothing for a node that is not a started child.
 */
export async function parkChild(tx: TreeTx, nodeId: string): Promise<string[]> {
  const node = await tx.node(nodeId);
  if (node === undefined) return [];
  const key = childKey(node.treeId, nodeId);
  const child = await tx.read(PiChildDocs, key);
  if (child?.state !== "started") return [];
  await tx.put(PiChildDocs, key, { ...child, state: "parked" });
  return startReady(tx, node.treeId);
}

/**
 * A parked child's card was answered: it runs again and takes a wave slot, even past the cap,
 * since the user is waiting on it.
 */
export async function unparkChild(tx: TreeTx, nodeId: string): Promise<void> {
  const node = await tx.node(nodeId);
  if (node === undefined) return;
  const key = childKey(node.treeId, nodeId);
  const child = await tx.read(PiChildDocs, key);
  if (child?.state === "parked") await tx.put(PiChildDocs, key, { ...child, state: "started" });
}

/**
 * Marks a started child done and starts the children that were waiting on it, or on a wave slot.
 * Returns the ids it started; nothing for a node that is not a started child (a waiting child that
 * ran for a message has not done its brief; a parked one waits on a card).
 */
export async function settleChild(tx: TreeTx, nodeId: string): Promise<string[]> {
  const node = await tx.node(nodeId);
  if (node === undefined) return [];
  const key = childKey(node.treeId, nodeId);
  const child = await tx.read(PiChildDocs, key);
  if (child?.state !== "started") return [];
  await tx.put(PiChildDocs, key, { ...child, state: "done" });
  return startReady(tx, node.treeId);
}

/** What the graph shows for one child: the open dependencies it waits on, and whom it unblocks. */
export interface ChildLinks {
  /** Open dependencies, in the order the child lists them. */
  readonly waitingOn: readonly string[];
  /** Direct dependents that still wait on it. Nodes further down a chain are not counted. */
  readonly unblocks: readonly string[];
}

export function childLinks(children: readonly StoredEntry<PiChild>[]): Map<string, ChildLinks> {
  const states = new Map(children.map((child) => [child.key, child.value.state]));
  const open = (id: string) => !isSettled(states.get(id) ?? "done");
  const links = new Map<string, { waitingOn: string[]; unblocks: string[] }>();
  const linksOf = (id: string) => {
    let found = links.get(id);
    if (found === undefined) {
      found = { waitingOn: [], unblocks: [] };
      links.set(id, found);
    }
    return found;
  };
  for (const { key, value } of children) {
    const own = linksOf(key);
    for (const dep of value.dependsOn) {
      if (!open(dep)) continue;
      own.waitingOn.push(dep);
      if (!isSettled(value.state)) linksOf(dep).unblocks.push(key);
    }
  }
  return links;
}
