/**
 * What a pi node is told about its place in the tree (option1-rewrite.md slice 40). The host's
 * `canopy-node` extension appends this text to pi's system prompt at `before_agent_start`.
 *
 * The text is rebuilt on every run, so it must stay byte-stable while the tree holds still: a
 * change rewrites the system prompt and costs the prompt cache. It names only things that change
 * rarely (who the node is, its parent, brief, workspace, dependencies' reports, the nodes below
 * it) and never a status or a time. `list_nodes` gives the live states.
 */
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import type { NodeRecord, TreeReader } from "@/features/engine/ports/tree-store";
import { JournalDocs } from "@/features/journal/node-messages/node-message-docs";
import { childKey, PiChildDocs, type PiChild } from "../children/children";
import { LEAD_ROLES } from "../children/propose-children-tool";
import { EDITING_ROLES } from "../editing/start-editing";
import { piChildOwns } from "../owns/pi-owns";
import { nodeWrites } from "../tools/tool-list";
import { gitKey, PiGitDocs, type PiNodeGit } from "../worktrees/node-git";

/** Most nodes the roster names; the rest are counted. */
export const MAX_ROSTER = 40;
/** Most characters of a dependency's report the text quotes. */
export const REPORT_CHARS_MAX = 2_000;

export interface NodePromptNode {
  readonly id: string;
  readonly title: string;
}

/** Everything the text says, read from the tree store. */
export interface NodePromptInput {
  readonly node: NodePromptNode & { readonly role: ThreadRole };
  readonly treeTitle: string;
  /** Absent for the tree's HEAD. */
  readonly parent?: NodePromptNode;
  /** A child's brief; a HEAD's brief is its first message. */
  readonly brief?: string;
  readonly owns?: readonly string[];
  readonly cwd: string | undefined;
  readonly git?: PiNodeGit;
  /** The sibling nodes it waited for, each with its latest report. */
  readonly dependencies: readonly (NodePromptNode & { readonly report?: string })[];
  /** A lead's: every node below it, in creation order. */
  readonly below: readonly (NodePromptNode & { readonly parentTitle: string })[];
}

const named = ({ id, title }: NodePromptNode): string => `"${title}" (${id})`;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function roleLine(input: NodePromptInput): string {
  const { node, parent } = input;
  if (parent === undefined) return "the HEAD of this tree. You lead it and report to the user";
  if (node.role === "sub_head") {
    return `a sub-head below ${named(parent)}. You lead the nodes below you and report to your parent`;
  }
  if (!nodeWrites(node.role)) {
    return input.git?.worktree === undefined
      ? `a discuss node below ${named(parent)}. You read and answer`
      : `a discuss node below ${named(parent)}, editing in a worktree of your own`;
  }
  return `a build node below ${named(parent)}`;
}

function workspaceLine(input: NodePromptInput): string {
  const { node, cwd, git } = input;
  if (git?.worktree !== undefined) {
    const { path, base, startSha } = git.worktree;
    return (
      `Workspace: the worktree ${path}, on branch ${git.branch}, cut from ${base} at ${startSha}. ` +
      "Commit on your branch as you go, with descriptive messages. Never push, switch branches or " +
      `run git worktree. When you are done, your commits land on ${base}.`
    );
  }
  const where =
    git === undefined
      ? cwd === undefined
        ? undefined
        : `Workspace: ${cwd}.`
      : `Workspace: ${git.repoPath}, on branch ${git.branch}.` +
        (git.mergeInto === undefined ? "" : ` The user merges it into ${git.mergeInto}.`);
  const writes = nodeWrites(node.role)
    ? ""
    : " Your tools only read here: writes and edits are refused." +
      (EDITING_ROLES.has(node.role) && input.parent !== undefined
        ? " To change files, call start_editing first: it gives you a worktree of your own."
        : "");
  return `${where ?? "Workspace: your parent's folder."}${writes}`;
}

function toolsLine(input: NodePromptInput): string {
  const lead = LEAD_ROLES.has(input.node.role);
  const parts: string[] = [];
  if (lead) {
    parts.push(
      "Split work into child nodes with propose_children; each starts once the nodes it depends " +
        "on are done, and reports back to you. list_nodes shows their states.",
    );
  }
  parts.push(
    input.parent === undefined
      ? "When the tree's work is done, tell the user with report."
      : "When your brief is done, call report once: what you did, what other nodes can use, and " +
          "what you left open.",
  );
  parts.push(
    input.parent === undefined
      ? "Ask a node with ask; answer a node's question with reply. Ask the user with ask_user."
      : 'Ask your parent ("parent") or another node with ask; answer a question with reply.',
  );
  return parts.join(" ");
}

/** Pure: the text for one node. Equal inputs give equal bytes. */
export function renderNodePrompt(input: NodePromptInput): string {
  const lines = [
    `[canopy] You are node ${named(input.node)}, ${roleLine(input)}. Tree: "${input.treeTitle}".`,
  ];
  if (input.brief !== undefined) lines.push(`Brief: ${input.brief}`);
  if (input.owns !== undefined && input.owns.length > 0) {
    lines.push(`You own: ${input.owns.join(", ")}.`);
  }
  if (input.dependencies.length > 0) {
    lines.push(`Depends on: ${input.dependencies.map(named).join(", ")}; each is done.`);
    for (const dep of input.dependencies) {
      if (dep.report !== undefined) {
        lines.push(`Report from "${dep.title}": ${clip(dep.report, REPORT_CHARS_MAX)}`);
      }
    }
  }
  if (input.below.length > 0) {
    lines.push("Nodes below you:");
    for (const node of input.below.slice(0, MAX_ROSTER)) {
      lines.push(`- ${named(node)}, under "${node.parentTitle}"`);
    }
    const more = input.below.length - MAX_ROSTER;
    if (more > 0) lines.push(`- and ${more} more; list_nodes shows them all.`);
  }
  lines.push(workspaceLine(input), toolsLine(input));
  return `\n\n${lines.join("\n")}`;
}

/** The latest report each of `nodeIds` sent, by node id. */
async function latestReports(
  reader: TreeReader,
  treeId: string,
  nodeIds: ReadonlySet<string>,
): Promise<Map<string, string>> {
  const latest = new Map<string, { at: number; text: string }>();
  for (const { value } of await reader.list(JournalDocs, treeId)) {
    if (value.type !== "send" || !value.id.startsWith("report:")) continue;
    if (value.nodeId === undefined || !nodeIds.has(value.nodeId)) continue;
    const seen = latest.get(value.nodeId);
    if (seen === undefined || value.at >= seen.at) {
      latest.set(value.nodeId, { at: value.at, text: value.text });
    }
  }
  return new Map([...latest].map(([id, { text }]) => [id, text]));
}

/** The nodes below `me`, each after its parent, in creation order. */
function nodesBelow(members: readonly NodeRecord[], me: NodeRecord): NodeRecord[] {
  const below = new Set([me.id]);
  const found: NodeRecord[] = [];
  for (const node of members) {
    if (node.parentId !== undefined && below.has(node.parentId)) {
      below.add(node.id);
      found.push(node);
    }
  }
  return found;
}

/** The node's prompt text, or undefined for a node that is not in a pi tree. */
export async function readNodePrompt(
  reader: TreeReader,
  { nodeId, cwd }: { nodeId: string; cwd: string | undefined },
): Promise<string | undefined> {
  const me = await reader.node(nodeId);
  if (me === undefined) return undefined;
  const members = await reader.members(me.treeId);
  const byId = new Map(members.map((node) => [node.id, node]));
  const head = byId.get(me.treeId);
  const parent = me.parentId === undefined ? undefined : byId.get(me.parentId);
  const child: PiChild | undefined = await reader.read(PiChildDocs, childKey(me.treeId, me.id));
  // A worktree the node has not moved into yet (`start_editing`) is not its workspace: the move
  // happens between turns, and the text changes with it.
  const ownGit = await reader.read(PiGitDocs, gitKey(me.treeId, me.id));
  const git = ownGit?.worktree !== undefined && ownGit.worktree.path !== cwd ? undefined : ownGit;
  const depIds = child?.dependsOn ?? [];
  const reports =
    depIds.length === 0
      ? new Map<string, string>()
      : await latestReports(reader, me.treeId, new Set(depIds));
  const dependencies = depIds.flatMap((id) => {
    const dep = byId.get(id);
    if (dep === undefined) return [];
    const report = reports.get(id);
    return [{ id, title: dep.title, ...(report === undefined ? {} : { report }) }];
  });
  const below = LEAD_ROLES.has(me.role)
    ? nodesBelow(members, me).map((node) => ({
        id: node.id,
        title: node.title,
        parentTitle: byId.get(node.parentId ?? "")?.title ?? "?",
      }))
    : [];
  return renderNodePrompt({
    node: { id: me.id, title: me.title, role: me.role },
    treeTitle: head?.title ?? me.title,
    ...(parent === undefined ? {} : { parent: { id: parent.id, title: parent.title } }),
    ...(child === undefined ? {} : { brief: child.brief }),
    ...(child === undefined ? {} : { owns: piChildOwns(child) }),
    cwd,
    ...(git === undefined ? {} : { git }),
    dependencies,
    below,
  });
}
