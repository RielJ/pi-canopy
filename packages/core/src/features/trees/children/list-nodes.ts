/**
 * `list_nodes`: the nodes below the caller, in the structure the graph draws. A lead's nodes are
 * indented below it, and each line of nodes goes from top to bottom.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { rowsOf } from "@pi-canopy/shared/places/rows";
import { z } from "zod";
import { idAndTitle } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import { isOpen, stateName } from "./child-state";
import { byThreadId, pausedBy, stuckLoops } from "./paused";

/** The nodes of one lead: each followed by the ones after it. */
function inLines(nodes: readonly ThreadRecord[]): ThreadRecord[] {
  const ids = new Set(nodes.map(({ id }) => id));
  const seen = new Set<ThreadId>();
  const from = (node: ThreadRecord): ThreadRecord[] => {
    if (seen.has(node.id)) return [];
    seen.add(node.id);
    return [node, ...nodes.filter(({ afterId }) => afterId === node.id).flatMap(from)];
  };
  const tops = nodes.filter(({ afterId }) => afterId === null || !ids.has(afterId));
  // The second pass is for places in a loop, which only bad data has.
  return [...tops, ...nodes].flatMap(from);
}

export function createListNodesTool({
  records,
}: {
  records: Pick<ThreadRecords, "getThread" | "listThreads">;
}): NodeTool {
  return defineNodeTool({
    name: "list_nodes",
    description:
      "List the nodes below you as the graph shows them: ID, title, state, row, the node each " +
      "comes after, what else it waits for and why, and whether it started early, is paused, or is stuck: " +
      "in a loop of nodes that wait for each other for ever.",
    args: z.strictObject({}),
    execute(_args, { threadId }) {
      const me = records.getThread(threadId);
      if (me === undefined) return toolError("This node has no record.");
      const members = records
        .listThreads({ treeId: me.treeId, archived: true })
        .toSorted((a, b) => a.order - b.order);
      const byId = byThreadId(members);
      const loops = stuckLoops(byId);
      const rows = rowsOf(
        members.map(({ id, parentId, afterId, dependsOn }) => ({
          id,
          parentId,
          afterId,
          waitsFor: dependsOn.filter((dep) => dep !== afterId),
        })),
      );
      const line = (node: ThreadRecord): string => {
        const withNeed = (dep: ThreadRecord): string => {
          const need = node.needs[dep.id];
          return need === undefined ? dep.label : `${dep.label} (${need})`;
        };
        const after = node.afterId === null ? undefined : byId.get(node.afterId);
        const waits = node.dependsOn
          .filter((id) => id !== node.afterId)
          .flatMap((id) => byId.get(id) ?? [])
          .filter(isOpen);
        const paused = pausedBy(node, byId);
        const stuckWith = (loops.find((loop) => loop.includes(node)) ?? []).filter(
          (other) => other !== node,
        );
        const facts = [
          paused.length === 0
            ? stateName(node)
            : `paused: needs ${paused.map(withNeed).join(", ")}, which ` +
              `${paused.length === 1 ? "is" : "are"} dropped`,
          `row ${rows.get(node.id) ?? 0}`,
          ...(after === undefined
            ? []
            : [`after ${after.label}${node.startedEarly ? " (started early)" : ""}`]),
          ...(waits.length === 0 ? [] : [`waits for ${waits.map(withNeed).join(", ")}`]),
          ...(stuckWith.length === 0
            ? []
            : [`stuck with ${stuckWith.map(({ label }) => label).join(", ")}`]),
        ];
        return `- ${idAndTitle(node)} [${facts.join("; ")}]`;
      };
      const below = (parentId: ThreadId, depth: number): string[] =>
        inLines(members.filter((node) => node.parentId === parentId)).flatMap((node) => [
          `${"  ".repeat(depth)}${line(node)}`,
          ...below(node.id, depth + 1),
        ]);
      const lines = below(me.id, 0);
      return toolText(lines.length === 0 ? "No nodes below you." : lines.join("\n"));
    },
  });
}
