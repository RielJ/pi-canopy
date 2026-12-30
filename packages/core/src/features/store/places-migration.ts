/** Migration 53: gives every node its stored place and its ID, and turns its links into waits. */
import type { DatabaseSync } from "node:sqlite";
import { drawnAfter } from "@pi-canopy/shared/places/drawn-after";
import { HEAD_LABEL, labelPrefix, nodeLabel } from "@pi-canopy/shared/places/node-label";
import { rowsOf } from "@pi-canopy/shared/places/rows";
import { z } from "zod";

const NodeSchema = z.object({
  id: z.string(),
  tree_id: z.string(),
  parent_id: z.string().nullable(),
  number: z.number(),
  archived: z.number(),
  lifecycle: z.string(),
});
type Node = z.infer<typeof NodeSchema>;

const LinkSchema = z.object({ thread_id: z.string(), depends_on: z.string(), holds: z.number() });
type Link = z.infer<typeof LinkSchema>;

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group === undefined) groups.set(key(item), [item]);
    else group.push(item);
  }
  return groups;
}

/**
 * A node comes after the sibling it is drawn under. It started early when it did not wait for that
 * sibling and the sibling is still open; whether it once waited for a finished one is not known.
 * IDs follow the rows, in the order the nodes were added.
 */
export function givePlaces(db: DatabaseSync): void {
  const nodes = db
    .prepare("SELECT id, tree_id, parent_id, number, archived, lifecycle FROM threads")
    .all()
    .map((row) => NodeSchema.parse(row));
  const links = db
    .prepare("SELECT thread_id, depends_on, holds FROM thread_deps ORDER BY thread_id, position")
    .all()
    .map((row) => LinkSchema.parse(row));
  const linksOf = groupBy(links, (link) => link.thread_id);
  for (const [treeId, members] of groupBy(nodes, (node) => node.tree_id)) {
    placeTree({ db, treeId, members, linksOf });
  }
  linksToWaits(db);
}

/**
 * `after_id` and `started_early` now say whether a node waits for the one it comes after, so that
 * link goes. The others become plain waits, and none may hold a draft that nothing held before. So a
 * draft loses its links to dropped nodes, which would pause it now, and the links that never held it
 * unless the other node is completed.
 */
function linksToWaits(db: DatabaseSync): void {
  db.exec(`
    DELETE FROM thread_deps
      WHERE depends_on = (SELECT after_id FROM threads WHERE id = thread_id);
    DELETE FROM thread_deps
      WHERE (SELECT lifecycle FROM threads WHERE id = thread_id) = 'draft'
        AND (SELECT lifecycle = 'dropped' OR (holds = 0 AND lifecycle <> 'completed')
             FROM threads WHERE id = depends_on);
    UPDATE thread_deps SET holds = 1;
  `);
}

function placeTree({
  db,
  treeId,
  members,
  linksOf,
}: {
  readonly db: DatabaseSync;
  readonly treeId: string;
  readonly members: readonly Node[];
  readonly linksOf: ReadonlyMap<string, readonly Link[]>;
}): void {
  const byId = new Map(members.map((node) => [node.id, node]));
  // The graph does not show an archived node, so it draws nothing below one.
  const isDrawn = (node: Node, link: Link) =>
    node.archived === 1 || byId.get(link.depends_on)?.archived === 0;
  const afterOf = drawnAfter(
    members.map((node) => ({
      id: node.id,
      parentId: node.parent_id,
      number: node.number,
      links: (linksOf.get(node.id) ?? [])
        .filter((link) => isDrawn(node, link))
        .map((link) => link.depends_on),
    })),
  );
  const rows = rowsOf(
    members.map((node) => ({
      id: node.id,
      parentId: node.parent_id,
      afterId: afterOf.get(node.id) ?? null,
      waitsFor: (linksOf.get(node.id) ?? []).map((link) => link.depends_on),
    })),
  );

  const setPlace = db.prepare("UPDATE threads SET after_id = ?, started_early = ? WHERE id = ?");
  for (const node of members) {
    const afterId = afterOf.get(node.id) ?? null;
    if (afterId === null) continue;
    const waited = linksOf.get(node.id)?.some((l) => l.depends_on === afterId && l.holds === 1);
    const isFinished = ["completed", "dropped"].includes(byId.get(afterId)?.lifecycle ?? "");
    setPlace.run(afterId, waited === true || isFinished ? 0 : 1, node.id);
  }

  const setLabel = db.prepare("UPDATE threads SET label = ? WHERE id = ?");
  const used = new Map<string, number>();
  const inside = groupBy(
    members.filter((node) => node.id !== treeId).toSorted((a, b) => a.number - b.number),
    // A lead that is not in the tree: bad data, which still gets an ID.
    ({ parent_id: lead }) => (lead !== null && byId.has(lead) ? lead : treeId),
  );
  // A lead's ID is part of the IDs inside it, so leads go first.
  const queue = [{ id: treeId, label: HEAD_LABEL }];
  for (const lead of queue) {
    setLabel.run(lead.label, lead.id);
    for (const { id } of inside.get(lead.id) ?? []) {
      const prefix = labelPrefix({ leadLabel: lead.label, row: rows.get(id) ?? 1 });
      const nth = (used.get(prefix) ?? 0) + 1;
      used.set(prefix, nth);
      queue.push({ id, label: nodeLabel({ prefix, nth }) });
    }
  }
  const setUsed = db.prepare("INSERT INTO label_letters (tree_id, prefix, used) VALUES (?, ?, ?)");
  for (const [prefix, count] of used) setUsed.run(treeId, prefix, count);
}
