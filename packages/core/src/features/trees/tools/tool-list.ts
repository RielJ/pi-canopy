/**
 * Which canopy tools a node gets. To add a tool: add its name to {@link NodeToolName}, give it to
 * the roles that need it in {@link TOOLS_BY_ROLE}, and pass its definition where the trees feature
 * builds the {@link NodeToolSet}; the compiler flags the places that are missing.
 */
import type { ThreadRole } from "../roles/roles";
import type { NodeTool } from "./define-tool";

export type NodeToolName =
  | "propose_children"
  | "list_nodes"
  | "remove_node"
  | "move_node"
  | "update_node"
  | "start_editing"
  | "report";

export type NodeToolSet = Readonly<Record<NodeToolName, NodeTool>>;

const TOOLS_BY_ROLE: Record<ThreadRole, readonly NodeToolName[]> = {
  lead: ["propose_children", "list_nodes", "remove_node", "move_node", "update_node", "report"],
  build: ["list_nodes", "report"],
  discuss: ["list_nodes", "start_editing", "report"],
};

/** The tree's head has no parent, so it gets no `report`. */
export function toolNamesFor({
  role,
  isHead,
}: {
  readonly role: ThreadRole;
  readonly isHead: boolean;
}): readonly NodeToolName[] {
  return TOOLS_BY_ROLE[role].filter((name) => !(isHead && name === "report"));
}
