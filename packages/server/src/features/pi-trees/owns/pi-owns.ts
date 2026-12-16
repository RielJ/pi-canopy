/**
 * `owns` for pi trees (option1-rewrite.md slice 35b), the rules `runs/owns-guard.ts` applies to
 * thread trees, read from `pi.child` documents. Nothing here blocks a write.
 *
 * - A child's owns is its `propose_children` paths plus the ones `update_node` granted.
 * - The owners a node's writes are checked against are its tree's live children (waiting, started
 *   or parked): not the node itself, and not its ancestors, whose area holds their children's work.
 * - U7: a path a live child of this node owns was handed over, so a write there warns even inside
 *   the node's own owns.
 * - A granted path another live node also owns is shared: a write by either warns the other.
 */
import { ownedPathsOverlap, ownsWithGranted } from "@pi-canopy/shared/threads/plan-structure";
import type { TreeReader } from "@/features/engine/ports/tree-store";
import type { NodeOwns, TreeOwner } from "@/features/runs/owns-guard";
import { isSettled, type PiChild, PiChildDocs } from "../children/children";

/** A child's whole owns: its proposed paths, then the paths its parent granted. */
export function piChildOwns(child: Pick<PiChild, "owns" | "ownsGranted">): string[] {
  return ownsWithGranted({ planned: child.owns, granted: child.ownsGranted });
}

/** `nodeId`'s owns and the owners its writes are checked against; undefined for an unknown node. */
export async function piNodeOwns(
  reader: TreeReader,
  nodeId: string,
): Promise<NodeOwns | undefined> {
  const self = await reader.node(nodeId);
  if (self === undefined) return undefined;
  const members = await reader.members(self.treeId);
  const parentOf = new Map(members.map((node) => [node.id, node.parentId]));
  const ancestors = new Set<string>();
  for (let id = self.parentId; id !== undefined && !ancestors.has(id); id = parentOf.get(id)) {
    ancestors.add(id);
  }
  const children = await reader.list(PiChildDocs, self.treeId);
  const mine = children.find((child) => child.key === nodeId)?.value;
  const owners = children.filter(
    ({ key, value }) => key !== nodeId && !ancestors.has(key) && !isSettled(value.state),
  );
  const pathsOf = ({ key, value }: { key: string; value: PiChild }): TreeOwner[] =>
    piChildOwns(value).map((path) => ({ ownerId: key, path }));
  const others = owners.flatMap(pathsOf);
  const handed = owners.filter(({ value }) => value.parentId === nodeId).flatMap(pathsOf);
  const own = mine === undefined ? [] : piChildOwns(mine);
  const granted = ownsWithGranted({ planned: [], granted: mine?.ownsGranted });
  const shared = owners.flatMap((owner) => {
    const theirGrants = ownsWithGranted({ planned: [], granted: owner.value.ownsGranted });
    return pathsOf(owner).filter(
      ({ path }) =>
        granted.some((mineGranted) => ownedPathsOverlap(path, mineGranted)) ||
        (theirGrants.includes(path) && own.some((owned) => ownedPathsOverlap(path, owned))),
    );
  });
  return {
    rootId: self.treeId,
    own,
    others,
    ...(handed.length === 0 ? {} : { handed }),
    ...(shared.length === 0 ? {} : { shared }),
  };
}
