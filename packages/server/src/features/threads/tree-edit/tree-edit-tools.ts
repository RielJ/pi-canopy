/**
 * The tree-edit tools (`tree-edit.ts`): `list_nodes`, `remove_node`, `move_node`, `update_node`.
 * Every thread has them; only the HEAD and Discuss nodes of a HEAD-led feature may use them.
 *
 * `remove_node` on a subtree where a node already started waits for the user's approval
 * (`approvalGate`); removing drafts only goes straight through.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineTool, hook, ToolTask, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  LIST_NODES_TOOL_NAME,
  ListNodesArgsSchema,
  MOVE_NODE_TOOL_NAME,
  MoveNodeArgsSchema,
  REMOVE_NODE_TOOL_NAME,
  RemoveNodeArgsSchema,
  UPDATE_NODE_TOOL_NAME,
  UpdateNodeArgsSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import type { ApprovalRequest } from "@pi-canopy/shared/threads/approval";
import { z } from "zod";
import { approvalGate } from "@/features/runs/approvals/approval-gate";
import type { Scoped } from "./tree-scope";
import type { TreeEdits } from "./tree-edit";

/** The reason the user sees on a `remove_node` approval card. */
export const REMOVE_STARTED_REASON = "removes nodes that already started; their runs stop";

function parameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return rest;
}

function result(scoped: Scoped<string>) {
  return scoped.ok
    ? { output: [{ type: "text" as const, text: scoped.value }] }
    : { output: [{ type: "text" as const, text: scoped.message }], isError: true };
}

function invalid(error: z.ZodError) {
  return { output: [{ type: "text" as const, text: z.prettifyError(error) }], isError: true };
}

export function createTreeEditTools(edits: () => TreeEdits): ToolRegistration[] {
  return [
    defineTool({
      name: LIST_NODES_TOOL_NAME,
      description:
        "HEAD and sub-heads only: list the nodes below you as a tree: id, title, mode, status and what each waits for. " +
        "Call it before editing the tree.",
      parameters: parameters(ListNodesArgsSchema),
      replay: "safe",
      execute: async (rawArgs, api) => {
        const args = ListNodesArgsSchema.safeParse(rawArgs ?? {});
        if (!args.success) return invalid(args.error);
        return result(edits().list(String(api.conversationId)));
      },
    }),
    defineTool({
      name: REMOVE_NODE_TOOL_NAME,
      description:
        "HEAD and sub-heads only: remove a node below you that is not Done, with every node below it; their runs stop. " +
        "To keep a child, move_node it first. Removing a node that started waits for the user.",
      parameters: parameters(RemoveNodeArgsSchema),
      replay: "safe",
      execute: async (rawArgs, api) => {
        const args = RemoveNodeArgsSchema.safeParse(rawArgs);
        if (!args.success) return invalid(args.error);
        return result(
          await edits().remove({
            editorId: String(api.conversationId),
            ref: args.data.threadId,
            reason: args.data.reason,
          }),
        );
      },
    }),
    defineTool({
      name: MOVE_NODE_TOOL_NAME,
      description:
        "HEAD and sub-heads only: move a node below you that is not Done, with its subtree, under a new parent: you or " +
        "another node below you. The new parent judges it. A draft moved under a Build node " +
        "waits for it and builds on its branch; a started node keeps its branch.",
      parameters: parameters(MoveNodeArgsSchema),
      replay: "safe",
      execute: async (rawArgs, api) => {
        const args = MoveNodeArgsSchema.safeParse(rawArgs);
        if (!args.success) return invalid(args.error);
        return result(
          await edits().move({
            editorId: String(api.conversationId),
            ref: args.data.threadId,
            parentRef: args.data.parentId,
            api,
          }),
        );
      },
    }),
    defineTool({
      name: UPDATE_NODE_TOOL_NAME,
      description:
        "HEAD and sub-heads only: change a node below you that is not Done: its title, its brief, what a draft waits " +
        "for, or the paths a Build node owns (owns adds paths). A started node gets the new brief or owns as its " +
        "next message. When a node's fix needs files outside its owns, grant them here instead of removing the " +
        "node and proposing a new one.",
      parameters: parameters(UpdateNodeArgsSchema),
      replay: "safe",
      execute: async (rawArgs, api) => {
        const args = UpdateNodeArgsSchema.safeParse(rawArgs);
        if (!args.success) return invalid(args.error);
        return result(
          await edits().update({
            editorId: String(api.conversationId),
            args: args.data,
            callId: api.callId,
            api,
          }),
        );
      },
    }),
  ];
}

/** The approval a call needs: a `remove_node` that would stop started work; else undefined. */
export function removeApproval(
  edits: TreeEdits,
  call: { readonly id: string; readonly name: string; readonly arguments: unknown },
  editorId: string,
): ApprovalRequest | undefined {
  if (call.name !== REMOVE_NODE_TOOL_NAME) return undefined;
  const args = RemoveNodeArgsSchema.safeParse(call.arguments);
  if (!args.success || !edits.removeStopsWork(editorId, args.data.threadId)) return undefined;
  return {
    callId: call.id,
    tool: call.name,
    reason: REMOVE_STARTED_REASON,
    // From the call alone, so every wake of the gate reads the same key.
    detail: `${args.data.threadId}: ${args.data.reason}`,
  };
}

/** Parks a `remove_node` that would stop started work until the user approves it. */
export function createTreeEditGate(edits: () => TreeEdits, context: Context) {
  return hook(ToolTask, {
    beforeTool: async (call, api) => {
      const request = removeApproval(edits(), call, String(api.conversationId));
      return request === undefined ? undefined : approvalGate(api, request, context);
    },
  });
}
