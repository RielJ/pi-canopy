import type { TreeEdge, TreeNode } from "@pi-canopy/shared/tree/tree";
import { waitText } from "@/features/threads/wait-text";

/** The fork group siblings of a thread (W10.2), with how many of them are Done. */
export type Siblings = {
  readonly nodes: readonly TreeNode[];
  readonly done: number;
};

/**
 * The other branches of the thread's fork group, in graph order (W10.2). A HEAD, or any thread
 * outside a fork group, has none.
 */
export function siblingsOf(nodes: ReadonlyMap<string, TreeNode>, threadId: string): Siblings {
  const groupId = nodes.get(threadId)?.forkGroupId ?? null;
  if (groupId === null) return { nodes: [], done: 0 };
  const siblings: TreeNode[] = [];
  let done = 0;
  for (const node of nodes.values()) {
    if (node.id === threadId || node.forkGroupId !== groupId) continue;
    siblings.push(node);
    if (node.status.kind === "done") done += 1;
  }
  return { nodes: siblings, done };
}

/**
 * The thread's whole fork group, the thread included, in graph order, for the Graph section's
 * Siblings list (n/m done). A HEAD, or any thread outside a fork group, has none.
 */
export function forkGroupOf(nodes: ReadonlyMap<string, TreeNode>, threadId: string): Siblings {
  const groupId = nodes.get(threadId)?.forkGroupId ?? null;
  if (groupId === null) return { nodes: [], done: 0 };
  return countDone([...nodes.values()].filter((node) => node.forkGroupId === groupId));
}

/** The threads whose parent is this one, in graph order, with how many of them are Done. */
export function childrenOf(nodes: ReadonlyMap<string, TreeNode>, threadId: string): Siblings {
  return countDone([...nodes.values()].filter((node) => node.parentId === threadId));
}

/**
 * Every thread's children keyed by parent id, in graph order: the Children list's sub-branches,
 * built once per graph change instead of one scan per row.
 */
export function childrenByParent(
  nodes: ReadonlyMap<string, TreeNode>,
): ReadonlyMap<string, readonly TreeNode[]> {
  const byParent = new Map<string, TreeNode[]>();
  for (const node of nodes.values()) {
    if (node.parentId === null) continue;
    const list = byParent.get(node.parentId);
    if (list === undefined) byParent.set(node.parentId, [node]);
    else list.push(node);
  }
  return byParent;
}

function countDone(list: TreeNode[]): Siblings {
  return { nodes: list, done: list.filter((node) => node.status.kind === "done").length };
}

/** The thread at the other end of a wait, and what the wait is for. */
export type WaitLink = { readonly node: TreeNode; readonly note: string | undefined };

const noteOf = (edge: TreeEdge): string | undefined =>
  edge.handOver === "lost" ? `${edge.need ?? "This"}, does not come` : waitText(edge);

/** The threads that wait for this one to hand something over. A dropped one no longer does. */
export function handsOverTo(
  nodes: ReadonlyMap<string, TreeNode>,
  edges: ReadonlyMap<string, TreeEdge>,
  threadId: string,
): WaitLink[] {
  return [...edges.values()].flatMap((edge) => {
    if (edge.handOver === undefined || edge.source !== threadId) return [];
    const node = nodes.get(edge.target);
    if (node === undefined || node.lifecycle === "dropped") return [];
    return [{ node, note: noteOf(edge) }];
  });
}

/**
 * The threads this one waits on (FR-11), from the graph's `dependency` edges (dependency →
 * dependent). A dependency the topic doesn't list (not loaded, or deleted) is left out.
 */
export function waitsOnOf(
  nodes: ReadonlyMap<string, TreeNode>,
  edges: ReadonlyMap<string, TreeEdge>,
  threadId: string,
): WaitLink[] {
  const waitsOn: WaitLink[] = [];
  for (const edge of edges.values()) {
    if (edge.kind !== "dependency" || edge.target !== threadId) continue;
    const node = nodes.get(edge.source);
    if (node !== undefined) waitsOn.push({ node, note: noteOf(edge) });
  }
  return waitsOn;
}

/**
 * The thread's `dependsOn` ids from the live `dependency` edges, including dependencies the topic
 * doesn't list, so a PATCH built from it drops none of them.
 */
export function dependsOnOf(edges: ReadonlyMap<string, TreeEdge>, threadId: string): string[] {
  const ids: string[] = [];
  for (const edge of edges.values()) {
    if (edge.kind === "dependency" && edge.target === threadId) ids.push(edge.source);
  }
  return ids;
}

/**
 * What "Link a thread this waits on…" offers (FR-11): every thread in the root except this one,
 * its descendants (they would wait on it through the parent tree) and the threads it already waits
 * on. Cycles through other dependencies are left to the server, which refuses them.
 */
export function linkCandidates(
  nodes: ReadonlyMap<string, TreeNode>,
  threadId: string,
  dependsOn: readonly string[],
): TreeNode[] {
  const rootId = nodes.get(threadId)?.rootId;
  const children = new Map<string, string[]>();
  for (const node of nodes.values()) {
    if (node.parentId === null) continue;
    children.set(node.parentId, [...(children.get(node.parentId) ?? []), node.id]);
  }
  const excluded = new Set([threadId, ...dependsOn]);
  const stack = [...(children.get(threadId) ?? [])];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (excluded.has(next)) continue;
    excluded.add(next);
    stack.push(...(children.get(next) ?? []));
  }
  return [...nodes.values()].filter((node) => node.rootId === rootId && !excluded.has(node.id));
}

/**
 * The Pull prompts (W10.2): Done siblings, then Done dependencies, whose summaries this thread has
 * neither pulled nor dismissed. A thread that is both appears once.
 */
export function pullPrompts(input: {
  nodes: ReadonlyMap<string, TreeNode>;
  edges: ReadonlyMap<string, TreeEdge>;
  threadId: string;
  pulledFrom: readonly string[];
  dismissed: readonly string[];
}): TreeNode[] {
  const { nodes, edges, threadId } = input;
  const skip = new Set([...input.pulledFrom, ...input.dismissed]);
  const prompts = new Map<string, TreeNode>();
  const waitsOn = waitsOnOf(nodes, edges, threadId).map(({ node }) => node);
  for (const node of [...siblingsOf(nodes, threadId).nodes, ...waitsOn]) {
    if (node.status.kind === "done" && !skip.has(node.id)) prompts.set(node.id, node);
  }
  return [...prompts.values()];
}
