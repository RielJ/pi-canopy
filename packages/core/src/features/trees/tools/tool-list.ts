/**
 * Which canopy tools a node gets. To add a tool: add its name to {@link NodeToolName}, give it to
 * the roles that need it in {@link TOOLS_BY_ROLE}, and pass its definition where the trees feature
 * builds the {@link NodeToolSet}; the compiler flags the places that are missing.
 */
import { ASK_USER_TOOL_NAMES, type AskUserToolName } from "@pi-canopy/shared/canopy-tools/ask-user";
import type { ThreadRole } from "../roles/roles";
import type { NodeTool } from "./define-tool";

export type NodeToolName =
  | "propose_children"
  | "list_nodes"
  | "remove_node"
  | "move_node"
  | "update_node"
  | "merge_anyway"
  | "start_editing"
  | "propose_build"
  | "start_sessions"
  | "propose_complete"
  | AskUserToolName
  | "ask"
  | "reply"
  | "withdraw_question"
  | "list_questions"
  | "report"
  | "hand_over"
  | "record_decision"
  | "list_decisions"
  | "suggest_tags"
  | "file_task"
  | "search_tasks"
  | "link_blocker"
  | "update_task"
  | "take_task"
  | "close_task";

export type NodeToolSet = Readonly<Record<NodeToolName, NodeTool>>;

/** Every role can ask, hand things over, share decisions, suggest tags and work with tasks. */
const SHARED: readonly NodeToolName[] = [
  ...ASK_USER_TOOL_NAMES,
  "ask",
  "reply",
  "withdraw_question",
  "list_questions",
  "hand_over",
  "record_decision",
  "list_decisions",
  "suggest_tags",
  "search_tasks",
  "file_task",
  "link_blocker",
  "update_task",
  "take_task",
  "close_task",
];

/** The user's own conversation: where to build, what to start, and when all of it is finished. */
const HEAD_ONLY: readonly NodeToolName[] = ["propose_build", "start_sessions", "propose_complete"];

const TOOLS_BY_ROLE: Record<ThreadRole, readonly NodeToolName[]> = {
  lead: [
    "propose_children",
    "list_nodes",
    "remove_node",
    "move_node",
    "update_node",
    "merge_anyway",
    "start_editing",
    "report",
  ],
  build: ["list_nodes", "report"],
  discuss: ["list_nodes", "start_editing", "report"],
};

/** Every tool canopy gives some session. */
export const CANOPY_TOOL_NAMES: ReadonlySet<NodeToolName> = new Set([
  ...HEAD_ONLY,
  ...SHARED,
  ...Object.values(TOOLS_BY_ROLE).flat(),
]);

/** What only a node with a parent gets. A head asks where to build with `propose_build`. */
const BELOW_HEAD: ReadonlySet<NodeToolName> = new Set(["report", "start_editing"]);

export function toolNamesFor({
  role,
  isHead,
}: {
  readonly role: ThreadRole;
  readonly isHead: boolean;
}): readonly NodeToolName[] {
  const own = [...TOOLS_BY_ROLE[role], ...SHARED];
  return isHead ? [...HEAD_ONLY, ...own.filter((name) => !BELOW_HEAD.has(name))] : own;
}
