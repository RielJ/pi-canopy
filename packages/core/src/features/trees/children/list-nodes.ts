/** `list_nodes`: the nodes below the caller, as an indented tree. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import { nodeLabel } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import { isOpen, stateName } from "./child-state";

export function createListNodesTool({
  records,
}: {
  records: Pick<ThreadRecords, "getThread" | "listThreads">;
}): NodeTool {
  return defineNodeTool({
    name: "list_nodes",
    description:
      "List the nodes below you as a tree: number, title, state, and what each waits for and " +
      "builds on.",
    args: z.strictObject({}),
    execute(_args, { threadId }) {
      const me = records.getThread(threadId);
      if (me === undefined) return toolError("This node has no record.");
      const members = records
        .listThreads({ treeId: me.treeId, archived: true })
        .toSorted((a, b) => a.order - b.order);
      const byId = new Map(members.map((thread) => [thread.id, thread]));
      const line = (thread: ThreadRecord): string => {
        const waits = thread.dependsOn.flatMap((id) => {
          const dep = byId.get(id);
          return dep !== undefined && isOpen(dep) ? [`#${dep.number}`] : [];
        });
        const builtOn = thread.buildsOn.flatMap((id) => {
          const node = byId.get(id);
          return node === undefined ? [] : [`#${node.number}`];
        });
        const suffix =
          (waits.length > 0 ? `, waits on ${waits.join(", ")}` : "") +
          (builtOn.length > 0 ? `, builds on ${builtOn.join(", ")}` : "");
        return `- ${nodeLabel(thread)} [${stateName(thread)}${suffix}]`;
      };
      const below = (parentId: ThreadId, depth: number): string[] =>
        members
          .filter((thread) => thread.parentId === parentId)
          .flatMap((thread) => [
            `${"  ".repeat(depth)}${line(thread)}`,
            ...below(thread.id, depth + 1),
          ]);
      const lines = below(me.id, 0);
      return toolText(lines.length === 0 ? "No nodes below you." : lines.join("\n"));
    },
  });
}
