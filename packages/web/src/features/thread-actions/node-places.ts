/**
 * What the move and drop dialogs ask, read from the tree. The server checks every move and drop
 * itself (`trees/children/move-place.ts`, `mark-dropped.ts`).
 */
import type { TreeNode } from "@pi-canopy/shared/tree/tree";

export type PlacedNode = Pick<TreeNode, "id" | "parentId" | "afterId" | "lifecycle">;

const isOpen = ({ lifecycle }: PlacedNode) => lifecycle === "draft" || lifecycle === "active";

/** Only a node that has not started moves, or gets one before it. */
export function canMove(node: Pick<TreeNode, "parentId" | "lifecycle" | "archived">): boolean {
  return node.parentId !== null && node.lifecycle === "draft" && !node.archived;
}

/** The open nodes right after `id`. They move along with it, or stay. */
export const nodesAfter = <T extends PlacedNode>(nodes: readonly T[], id: string): T[] =>
  nodes.filter((node) => node.afterId === id && isOpen(node));

/** Every node after `id`, down its line. */
export function lineAfter<T extends PlacedNode>(nodes: readonly T[], id: string): T[] {
  const line: T[] = [];
  const seen = new Set([id]);
  const stack = [id];
  for (let above = stack.pop(); above !== undefined; above = stack.pop()) {
    for (const node of nodes) {
      if (node.afterId !== above || seen.has(node.id)) continue;
      seen.add(node.id);
      line.push(node);
      stack.push(node.id);
    }
  }
  return line;
}

/** The nodes `node` can come after, other than the one it comes after now. */
export function moveTargets<T extends PlacedNode>(nodes: readonly T[], node: PlacedNode): T[] {
  return nodes.filter(
    (other) =>
      other.parentId === node.parentId &&
      other.id !== node.id &&
      other.id !== node.afterId &&
      other.lifecycle !== "dropped",
  );
}

/**
 * What a drop of `id` does to the nodes after it. `waiting`: down its line, those that have not
 * started. `dropped`: these with every open node below them. `kept`: those that stay when the line
 * is dropped too, because work in them has started; what comes after them stays as well.
 */
export function dropEffects<T extends PlacedNode>(
  nodes: readonly T[],
  id: string,
): { readonly waiting: T[]; readonly dropped: T[]; readonly kept: T[] } {
  const within = (leadId: string): T[] =>
    nodes
      .filter((node) => node.parentId === leadId && isOpen(node))
      .flatMap((node) => [node, ...within(node.id)]);
  const waiting: T[] = [];
  const dropped: T[] = [];
  const kept: T[] = [];
  const seen = new Set([id]);
  const stack = [id];
  for (let above = stack.pop(); above !== undefined; above = stack.pop()) {
    for (const node of nodesAfter(nodes, above)) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      const whole = [node, ...within(node.id)];
      if (whole.some(({ lifecycle }) => lifecycle === "active")) {
        kept.push(node);
        continue;
      }
      waiting.push(node);
      dropped.push(...whole);
      stack.push(node.id);
    }
  }
  return { waiting, dropped, kept };
}
