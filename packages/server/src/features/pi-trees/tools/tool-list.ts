/**
 * What a pi node is offered, by role (option1-rewrite.md slice 32). pi gives every node its own
 * tools and the user's extensions; this list adds canopy's tools and names the pi tools a node is
 * not offered.
 *
 * - Every node: `report`, `message_node`, `ask`, `reply` and the task tools.
 * - A HEAD or sub-head (and a plain root, which leads its own tree): `propose_children`,
 *   `list_nodes`, `remove_node`, `move_node` and `update_node`. The tools check the role again
 *   when they run.
 * - Multi-model tools (`plan_multi`, `review_multi`) stay on for every node.
 * - The subagent tools are hidden below a tree's HEAD: a node is a small piece of work and its
 *   children are canopy nodes, not subagents. Such a node gets `request_tool`, and the user can
 *   turn them on for it (`request-tool.ts`).
 *
 * The node's {@link NodePolicy} carries the hidden list, so a change reaches an open session with
 * `session.setPolicy`.
 */
import { NodePolicy } from "@pi-canopy/host/protocol/messages";
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import type { CanopyTool } from "@/features/engine/tools/canopy-tool";
import { createNodeMessageTools } from "@/features/journal/node-messages/node-message-tools";
import { createChildTools, LEAD_ROLES } from "../children/propose-children-tool";
import { createTreeEditTools } from "../children/tree-edit-tools";
import { EDITING_ROLES } from "../editing/start-editing";
import { createRequestTool, ROOT_ROLES, SUBAGENT_TOOLS } from "./request-tool";

/**
 * Roles that only read: an Improve root and its drivers plan, and Discuss children (sub-heads,
 * helpers, plain discuss) work in their parent's folder, where a write would land in its work.
 */
const READ_ONLY_ROLES = new Set<ThreadRole>([
  "improve_head",
  "driver",
  "sub_head",
  "helper",
  "plain_discuss",
]);

/** Whether a node with `role` may write files in its folder. */
export function nodeWrites(role: ThreadRole): boolean {
  return !READ_ONLY_ROLES.has(role);
}

export interface PiToolListOptions {
  /** The task tools (`tasks` feature); read late, since that feature is composed after this one. */
  readonly tasks: () => readonly CanopyTool[];
  /** `start_editing`, offered to Discuss children (`EDITING_ROLES`); omit to offer none. */
  readonly startEditing?: CanopyTool;
}

export interface PiToolList {
  /** The canopy tools a node with `role` is offered, in a stable order. */
  canopyTools(role: ThreadRole): readonly CanopyTool[];
  /** The node's guard policy, with the pi tools it is not offered. */
  policy(node: {
    readonly role: ThreadRole;
    readonly parentId: string | undefined;
    readonly cwd: string;
    /**
     * The branches of a node whose folder is its own worktree: its own and the one it was cut
     * from. Such a node writes whatever its role, since its folder is nobody else's.
     */
    readonly git?: { readonly baseBranch: string; readonly nodeBranch: string };
    /** Hidden tools the user turned on for this node (`request_tool`). */
    readonly granted?: readonly string[];
  }): NodePolicy;
}

export function createPiToolList({ tasks, startEditing }: PiToolListOptions): PiToolList {
  const messaging = createNodeMessageTools();
  const children = [...createChildTools(), ...createTreeEditTools()];
  const requestTool = createRequestTool();
  return {
    canopyTools: (role) => [
      ...messaging,
      ...tasks(),
      ...(LEAD_ROLES.has(role) ? children : []),
      ...(startEditing !== undefined && EDITING_ROLES.has(role) ? [startEditing] : []),
      ...(ROOT_ROLES.has(role) ? [] : [requestTool]),
    ],
    policy: ({ role, parentId, cwd, git, granted = [] }) =>
      NodePolicy.parse({
        root: cwd,
        writes: nodeWrites(role) || git !== undefined,
        hiddenTools:
          parentId === undefined ? [] : SUBAGENT_TOOLS.filter((tool) => !granted.includes(tool)),
        ...(git === undefined ? {} : { git }),
      }),
  };
}
