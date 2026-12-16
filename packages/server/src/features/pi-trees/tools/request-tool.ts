/**
 * `request_tool` (option1-rewrite.md slice 42d). A node below the HEAD is not offered the subagent
 * tools: it is a small piece of work, and splitting work is canopy's job (`propose_children`). For
 * the rare node that needs one, `request_tool` raises an approval card; once the user approves,
 * the node's `pi.tool-grants` doc names the tools, its policy stops hiding them
 * (`createPiToolList`), and `piNodeTooling` pushes that policy to the open session, so the run's
 * next model request offers them.
 *
 * Asking for one subagent tool grants the set: a subagent is useless without its message and
 * close tools.
 */
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import { z } from "zod";
import { type DocKey, docKind } from "@/features/engine/ports/tree-store";
import {
  type CanopyTool,
  defineCanopyTool,
  toolError,
  toolText,
} from "@/features/engine/tools/canopy-tool";

export const REQUEST_TOOL_NAME = "request_tool";

/** The subagents extension's tools (`~/.pi/agent/extensions/subagents`). */
export const SUBAGENT_TOOLS = [
  "subagent",
  "subagent_message",
  "subagent_close",
  "subagent_attach",
  "subagents_list",
] as const;

/** Roles that only exist as a tree's root: they are offered every tool already. */
export const ROOT_ROLES: ReadonlySet<ThreadRole> = new Set<ThreadRole>([
  "improve_head",
  "feature_head",
  "plain_root",
]);

const PiToolGrantSchema = z.strictObject({ tools: z.array(z.string().min(1)) });

/** The hidden tools the user let a node use. Keyed by node id, scoped to the tree's root id. */
export const PiToolGrantDocs = docKind("pi.tool-grants", PiToolGrantSchema);

export function grantKey(treeId: string, nodeId: string): DocKey {
  return { scope: treeId, key: nodeId };
}

const RequestToolArgsSchema = z.strictObject({
  tool: z.enum(SUBAGENT_TOOLS).describe("The tool you need."),
  reason: z
    .string()
    .min(1)
    .describe("Why this node needs it, and why proposing children would not do."),
});

const REQUEST_REASON = "A node asks to run subagents";

export function createRequestTool(): CanopyTool {
  return defineCanopyTool({
    name: REQUEST_TOOL_NAME,
    label: "Request tool",
    description:
      "Rarely needed. Asks the user to turn on a tool canopy keeps off below the HEAD: the " +
      "subagent tools. Split work with your parent's children instead; ask only when this node " +
      "itself must run a subagent. The call waits for the user's answer; once approved the tools " +
      "are offered from your next step.",
    args: RequestToolArgsSchema,
    // Granting the same tools twice changes nothing.
    replay: "safe",
    approval: async (args, call, { store }) => {
      const node = await store.node(call.nodeId);
      if (node === undefined || node.parentId === undefined) return undefined;
      const grant = await store.read(PiToolGrantDocs, grantKey(node.treeId, node.id));
      if (grant?.tools.includes(args.tool) === true) return undefined;
      return {
        callId: call.toolCallId,
        tool: REQUEST_TOOL_NAME,
        reason: REQUEST_REASON,
        // From the call alone, so the model's retry after a late answer matches.
        detail: `${args.tool}: ${args.reason}`,
      };
    },
    execute: async (args, call, { store }) => {
      const node = await store.node(call.nodeId);
      if (node === undefined) return toolError(`node ${call.nodeId} is not in a tree`);
      if (node.parentId === undefined) return toolText(`${args.tool} is already available.`);
      const key = grantKey(node.treeId, node.id);
      const granted = await store.transact(async (tx) => {
        const grant = await tx.read(PiToolGrantDocs, key);
        if (grant?.tools.includes(args.tool) === true) return "already";
        if (call.approved !== true) return "refused";
        await tx.put(PiToolGrantDocs, key, {
          tools: [...new Set([...(grant?.tools ?? []), ...SUBAGENT_TOOLS])],
        });
        return "granted";
      });
      if (granted === "already") return toolText(`${args.tool} is already available.`);
      if (granted === "refused") return toolError("The user has not approved this request.");
      return toolText(
        `Approved: ${SUBAGENT_TOOLS.join(", ")} are offered from your next step. Close every ` +
          "subagent before you report: canopy does not mark you done while one runs.",
      );
    },
  });
}
