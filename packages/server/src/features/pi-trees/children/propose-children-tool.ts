/**
 * `propose_children` and `list_nodes` for pi trees (option1-rewrite.md slice 31). A HEAD or a
 * sub-head adds children below itself in one transaction: their node rows, their `pi.child`
 * documents and the prompts that start the ready ones (`children.ts`). Durable trees keep
 * `propose_threads` with its plan card and Launch.
 *
 * A replayed call returns the result it gave before and adds nothing: the result is stored under
 * the call's key in the same transaction.
 */
import { LIST_NODES_TOOL_NAME, ListNodesArgsSchema } from "@pi-canopy/shared/threads/agent-tools";
import {
  PROPOSE_CHILDREN_TOOL_NAME,
  type ProposedChild,
  ProposeChildrenArgsSchema,
} from "@pi-canopy/shared/threads/propose-children";
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import { z } from "zod";
import { docKind, type NodeRecord, type TreeTx } from "@/features/engine/ports/tree-store";
import {
  type CanopyTool,
  type CanopyToolResult,
  callKey,
  defineCanopyTool,
  toolError,
  toolText,
} from "@/features/engine/tools/canopy-tool";
import {
  childKey,
  childLinks,
  childrenOf,
  type PiChild,
  PiChildDocs,
  startReady,
  WAVE_CAP,
} from "./children";

/** Roles that may add children. */
export const LEAD_ROLES = new Set<ThreadRole>(["feature_head", "plain_root", "sub_head"]);

/** A call's stored result text, so a replay answers the same. Scope: tree id; key: call key. */
const Proposals = docKind("pi.proposal", z.object({ text: z.string() }));

function childRole(child: ProposedChild, rootRole: ThreadRole): ThreadRole {
  if (child.lead === true) return "sub_head";
  if (child.mode === "discuss") return "plain_discuss";
  return rootRole === "feature_head" ? "feature_build" : "plain_build";
}

type Order = { ok: true; order: number[] } | { ok: false; message: string };

/** The call's children ordered so each comes after the ones it depends on; cycles are refused. */
function creationOrder(deps: readonly (readonly number[])[], titles: readonly string[]): Order {
  const order: number[] = [];
  const placed = new Set<number>();
  while (order.length < deps.length) {
    const next = deps.findIndex(
      (needs, index) => !placed.has(index) && needs.every((need) => placed.has(need)),
    );
    if (next === -1) {
      const stuck = titles.filter((_, index) => !placed.has(index));
      return { ok: false, message: `These children wait on each other: ${stuck.join(", ")}.` };
    }
    placed.add(next);
    order.push(next);
  }
  return { ok: true, order };
}

async function propose(
  tx: TreeTx,
  me: NodeRecord,
  children: readonly ProposedChild[],
): Promise<CanopyToolResult> {
  const root = await tx.node(me.treeId);
  if (root === undefined) return toolError("This node's tree has no HEAD.");
  const existing = await childrenOf(tx, me.treeId);
  const mine = existing.filter((child) => child.value.parentId === me.id);
  const titles = children.map((child) => child.title);
  const taken = mine.filter((child) => titles.includes(child.value.title));
  if (taken.length > 0) {
    return toolError(
      `You already have children titled ${taken.map((child) => `"${child.value.title}"`).join(", ")}. ` +
        "Pick new titles, or use update_node on the existing ones.",
    );
  }

  // Each dependency is a sibling: an earlier child of mine (by id) or one in this call (by index).
  const earlier = new Map(mine.map((child) => [child.value.title, child.key]));
  const callDeps: number[][] = [];
  const oldDeps: string[][] = [];
  for (const child of children) {
    const inCall: number[] = [];
    const old: string[] = [];
    for (const title of child.dependsOnTitles ?? []) {
      const index = titles.indexOf(title);
      const id = earlier.get(title);
      if (title === child.title) return toolError(`"${child.title}" cannot wait on itself.`);
      if (index !== -1) inCall.push(index);
      else if (id !== undefined) old.push(id);
      else return toolError(`"${child.title}": none of your children is titled "${title}".`);
    }
    callDeps.push(inCall);
    oldDeps.push(old);
  }
  const order = creationOrder(callDeps, titles);
  if (!order.ok) return toolError(order.message);

  const ids = new Map<number, string>();
  let next = existing.reduce((max, child) => Math.max(max, child.value.order + 1), 0);
  for (const index of order.order) {
    const child = children[index];
    if (child === undefined) continue;
    const node = await tx.addNode({
      parentId: me.id,
      role: childRole(child, root.role),
      title: child.title,
    });
    ids.set(index, node.id);
    const doc: PiChild = {
      parentId: me.id,
      title: child.title,
      brief: child.brief,
      dependsOn: [
        ...(oldDeps[index] ?? []),
        ...(callDeps[index] ?? []).flatMap((dep) => ids.get(dep) ?? []),
      ],
      state: "waiting",
      order: next,
      ...(child.owns === undefined || child.owns.length === 0 ? {} : { owns: child.owns }),
    };
    next += 1;
    await tx.put(PiChildDocs, childKey(me.treeId, node.id), doc);
  }
  const started = new Set(await startReady(tx, me.treeId));

  const lines = children.map((child, index) => {
    const id = ids.get(index) ?? "?";
    const waits = child.dependsOnTitles ?? [];
    const state = started.has(id)
      ? "started"
      : waits.length > 0
        ? `waits on ${waits.join(", ")}`
        : `queued: ${WAVE_CAP} children already run`;
    return `- ${id} "${child.title}": ${state}`;
  });
  return toolText(
    [
      `Added ${children.length} ${children.length === 1 ? "child" : "children"}:`,
      ...lines,
      "Each reports back with `report` when it is done or needs you. End your turn to wait.",
    ].join("\n"),
  );
}

export function createChildTools(): CanopyTool[] {
  const proposeChildren = defineCanopyTool({
    name: PROPOSE_CHILDREN_TOOL_NAME,
    label: "Propose children",
    description:
      "HEAD and sub-heads only: split your work into child nodes below you. Each child gets its " +
      "brief as its first message and starts as soon as the children it depends on are done, " +
      `at most ${WAVE_CAP} at a time in this tree. Children report back when done; end your turn ` +
      "after this call to wait for them.",
    args: ProposeChildrenArgsSchema,
    replay: "safe",
    execute: async (args, call, { store }) =>
      store.transact(async (tx): Promise<CanopyToolResult> => {
        const me = await tx.node(call.nodeId);
        if (me === undefined) return toolError("This node has no row.");
        if (!LEAD_ROLES.has(me.role)) {
          return toolError(
            "Only a tree's HEAD or a sub-head adds children. Do the work yourself, or report " +
              "to your parent that it needs splitting.",
          );
        }
        const proposalKey = { scope: me.treeId, key: callKey(call) };
        const before = await tx.read(Proposals, proposalKey);
        if (before !== undefined) return toolText(before.text);
        const result = await propose(tx, me, args.children);
        if (result.isError) return result;
        const text = result.content.flatMap((part) => (part.type === "text" ? part.text : []));
        await tx.put(Proposals, proposalKey, { text: text.join("\n") });
        return result;
      }),
  });

  const listNodes = defineCanopyTool({
    name: LIST_NODES_TOOL_NAME,
    label: "List nodes",
    description: "List the nodes below you as a tree: id, title, state and what each waits for.",
    args: ListNodesArgsSchema,
    replay: "safe",
    execute: async (_args, call, { store }) =>
      store.transact(async (tx): Promise<CanopyToolResult> => {
        const me = await tx.node(call.nodeId);
        if (me === undefined) return toolError("This node has no row.");
        const members = await tx.members(me.treeId);
        const children = await childrenOf(tx, me.treeId);
        const docs = new Map(children.map((child) => [child.key, child.value]));
        const links = childLinks(children);
        const titleOf = (id: string) => docs.get(id)?.title ?? id;
        const below = (parentId: string, depth: number): string[] =>
          members
            .filter((node) => node.parentId === parentId)
            .flatMap((node) => {
              const doc = docs.get(node.id);
              const waits = links.get(node.id)?.waitingOn ?? [];
              const state = doc?.state ?? "started";
              const suffix = waits.length > 0 ? `, waits on ${waits.map(titleOf).join(", ")}` : "";
              return [
                `${"  ".repeat(depth)}- ${node.id} "${node.title}" [${state}${suffix}]`,
                ...below(node.id, depth + 1),
              ];
            });
        const lines = below(me.id, 0);
        return toolText(lines.length === 0 ? "No nodes below you." : lines.join("\n"));
      }),
  });

  return [proposeChildren, listNodes];
}
