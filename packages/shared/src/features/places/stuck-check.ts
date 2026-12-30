/**
 * Refuses an edit that would leave nodes waiting for each other for ever, also across leads.
 * Run it on the whole tree as it would be after the edit.
 */
import { type DependencyNode, findDependencyCycle } from "../plans/dependencies";
import { nodesAbove } from "./rows";

export type Wait =
  /** Ends when the other node is done. */
  | { readonly kind: "all"; readonly id: string }
  /** Ends when the other node hands one thing over. */
  | { readonly kind: "one"; readonly id: string; readonly isHandedOver: boolean };

export type CheckedNode = {
  readonly id: string;
  readonly parentId: string | null;
  readonly afterId: string | null;
  /** The wait for `afterId` was lifted. The place stays. */
  readonly startedEarly: boolean;
  readonly progress: "waiting" | "started" | "done";
  /** What it waits for before it starts, besides `afterId`. */
  readonly waits: readonly Wait[];
  /** Nodes it asked for something while running, and has no answer from yet. */
  readonly needs: readonly string[];
};

export type StuckError = {
  /**
   * `stuck`: none of these nodes could ever finish. `rows`: they could, but each would have to be
   * in a row below the others; a started-early or finished node still has its place.
   */
  readonly kind: "stuck" | "rows";
  /** The nodes in the loop, each once, from the first one found. */
  readonly loop: readonly string[];
};

const start = (id: string) => `start ${id}`;
const handOver = (id: string) => `handOver ${id}`;
const done = (id: string) => `done ${id}`;

/** What must happen before each event of an open node. A finished node has no events left. */
function eventsOf(nodes: readonly CheckedNode[]): (DependencyNode & { readonly nodeId: string })[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const open = nodes.filter((node) => node.progress !== "done");

  const doneInside = new Map<string, string[]>(open.map((node) => [node.id, []]));
  for (const node of open) {
    const seen = new Set([node.id]);
    let lead = node.parentId;
    while (lead !== null && !seen.has(lead)) {
      seen.add(lead);
      doneInside.get(lead)?.push(done(node.id));
      lead = byId.get(lead)?.parentId ?? null;
    }
  }

  const beforeStart = (node: CheckedNode): string[] => {
    if (node.progress === "started") return [];
    return [
      ...(node.parentId === null ? [] : [start(node.parentId)]),
      ...(node.afterId === null || node.startedEarly ? [] : [done(node.afterId)]),
      ...node.waits.flatMap((wait) => {
        if (wait.kind === "all") return [done(wait.id)];
        return wait.isHandedOver ? [] : [handOver(wait.id)];
      }),
    ];
  };

  return open.flatMap((node) => {
    const nodeId = node.id;
    return [
      { nodeId, id: start(nodeId), dependsOn: beforeStart(node) },
      { nodeId, id: handOver(nodeId), dependsOn: [start(nodeId), ...node.needs.map(handOver)] },
      {
        nodeId,
        id: done(nodeId),
        dependsOn: [handOver(nodeId), ...(doneInside.get(nodeId) ?? [])],
      },
    ];
  });
}

/** Null when every open node can finish and every node has a row. */
export function findStuck(nodes: readonly CheckedNode[]): StuckError | null {
  const events = eventsOf(nodes);
  const stuck = findDependencyCycle(events);
  if (stuck !== null) {
    const nodeOf = new Map(events.map(({ id, nodeId }) => [id, nodeId]));
    return { kind: "stuck", loop: [...new Set(stuck.map((id) => nodeOf.get(id) ?? id))] };
  }
  const rows = findDependencyCycle(
    nodes.map((node) => ({
      id: node.id,
      dependsOn: nodesAbove({ ...node, waitsFor: node.waits.map((wait) => wait.id) }),
    })),
  );
  return rows === null ? null : { kind: "rows", loop: [...new Set(rows)] };
}
