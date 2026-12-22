/**
 * Which canopy tools a node gets. To add a tool: add its name to {@link NodeToolName}, give it to
 * the roles that need it in {@link TOOLS_BY_ROLE}, and pass its definition where the trees feature
 * builds the {@link NodeToolSet}; the compiler flags the places that are missing.
 */
import type { ThreadRole } from "../roles/roles";
import type { NodeTool } from "./define-tool";

export type NodeToolName = "list_nodes";

export type NodeToolSet = Readonly<Record<NodeToolName, NodeTool>>;

const TOOLS_BY_ROLE: Record<ThreadRole, readonly NodeToolName[]> = {
  lead: ["list_nodes"],
  build: ["list_nodes"],
  discuss: ["list_nodes"],
};

export function toolNamesFor({
  role,
}: {
  readonly role: ThreadRole;
  readonly isHead: boolean;
}): readonly NodeToolName[] {
  return TOOLS_BY_ROLE[role];
}
