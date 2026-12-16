/**
 * `remove_node`, `move_node` and `update_node` for pi trees (option1-rewrite.md slice 31b). A HEAD
 * or sub-head edits the children below it; Durable trees keep `threads/tree-edit`.
 *
 * - Remove drops the node and every node below it that is not done (`dropped`, like done: it
 *   holds nothing up and never starts). Their turns are stopped. When one of them started, the
 *   user approves first, on a card (`NodeCards.gate` through the router).
 * - Move changes the node's parent; a started node keeps its session and reports to the new
 *   parent. Dependencies are between siblings only, so a node that waits on a sibling, or that a
 *   sibling waits on, moves only after `update_node` clears the link.
 * - Update changes the title, the brief, what a waiting node depends on, or the paths a Build
 *   node owns. A started node gets the new brief or owns as a queued message.
 *
 * The router logs each call's result with its writes, so a replayed call answers the same and
 * changes nothing twice.
 */
import {
  MOVE_NODE_TOOL_NAME,
  MoveNodeArgsSchema,
  REMOVE_NODE_TOOL_NAME,
  RemoveNodeArgsSchema,
  UPDATE_NODE_TOOL_NAME,
  UpdateNodeArgsSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import type {
  NodeRecord,
  StoredEntry,
  TreeReader,
  TreeTx,
} from "@/features/engine/ports/tree-store";
import {
  type CanopyTool,
  type CanopyToolResult,
  callKey,
  defineCanopyTool,
  toolError,
  toolText,
} from "@/features/engine/tools/canopy-tool";
import { childKey, isSettled, type PiChild, PiChildDocs, startReady } from "./children";
import { LEAD_ROLES } from "./propose-children-tool";

/** The reason the user sees on a `remove_node` approval card. */
export const REMOVE_STARTED_REASON = "removes nodes that already started; their runs stop";

const BUILD_ROLES = new Set<ThreadRole>(["feature_build", "plain_build"]);

/** What a node below the editor is, as the edit tools see it. */
interface Target {
  readonly node: NodeRecord;
  readonly doc: PiChild;
}

type Found<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

const fail = (error: string): Found<never> => ({ ok: false, error });

/** True when `id` is `ancestorId` or below it. */
function isWithin(
  members: ReadonlyMap<string, NodeRecord>,
  id: string,
  ancestorId: string,
): boolean {
  for (let at = members.get(id); at !== undefined;) {
    if (at.id === ancestorId) return true;
    at = at.parentId === undefined ? undefined : members.get(at.parentId);
  }
  return false;
}

/** The editor's tree as the edit tools read it. */
class TreeView {
  private constructor(
    readonly editor: NodeRecord,
    readonly members: ReadonlyMap<string, NodeRecord>,
    readonly docs: ReadonlyMap<string, PiChild>,
    readonly children: readonly StoredEntry<PiChild>[],
  ) {}

  static async read(reader: TreeReader & Pick<TreeTx, "list">, editorId: string) {
    const editor = await reader.node(editorId);
    if (editor === undefined) return fail("This node has no row.");
    if (!LEAD_ROLES.has(editor.role)) {
      return fail("Only a tree's HEAD or a sub-head edits nodes below it.");
    }
    const members = new Map((await reader.members(editor.treeId)).map((node) => [node.id, node]));
    const children = (await reader.list(PiChildDocs, editor.treeId)).toSorted(
      (a, b) => a.value.order - b.value.order,
    );
    const docs = new Map(children.map((child) => [child.key, child.value]));
    return { ok: true as const, value: new TreeView(editor, members, docs, children) };
  }

  /** A node strictly below the editor, by id, `thread:<id>` or unique title. */
  below(ref: string): Found<Target> {
    const bare = ref.trim().replace(/^thread:/, "");
    const inside = [...this.members.values()].filter(
      (node) => node.id !== this.editor.id && isWithin(this.members, node.id, this.editor.id),
    );
    const byId = inside.find((node) => node.id === bare);
    const byTitle = inside.filter((node) => node.title === bare);
    const node = byId ?? (byTitle.length === 1 ? byTitle[0] : undefined);
    if (node === undefined) {
      return byTitle.length > 1
        ? fail(`More than one node below you is titled "${bare}"; use its id from list_nodes.`)
        : fail(`No node below you is ${ref}. Call list_nodes for the ids.`);
    }
    const doc = this.docs.get(node.id);
    if (doc === undefined) return fail(`"${node.title}" is not a child node.`);
    return { ok: true, value: { node, doc } };
  }

  /** The node and every node below it, the node first. */
  subtree(rootId: string): NodeRecord[] {
    return [...this.members.values()].filter((node) => isWithin(this.members, node.id, rootId));
  }

  /** Open siblings it waits on, and open siblings that wait on it. */
  links(target: Target): { readonly waitsOn: string[]; readonly waitedOnBy: string[] } {
    const open = (id: string) => {
      const doc = this.docs.get(id);
      return doc !== undefined && !isSettled(doc.state);
    };
    return {
      waitsOn: target.doc.dependsOn.filter(open),
      waitedOnBy: this.children
        .filter(({ key, value }) => open(key) && value.dependsOn.includes(target.node.id))
        .map(({ key }) => key),
    };
  }

  title(id: string): string {
    return `"${this.members.get(id)?.title ?? id}"`;
  }
}

/** Nodes a removal drops: the target and every node below it that is not done. */
function dropping(view: TreeView, target: Target): Target[] {
  return view.subtree(target.node.id).flatMap((node) => {
    const doc = view.docs.get(node.id);
    return doc === undefined || isSettled(doc.state) ? [] : [{ node, doc }];
  });
}

const startedWork = (targets: readonly Target[]) =>
  targets.filter(({ doc }) => doc.state === "started" || doc.state === "parked");

const notDone = (target: Target): string | undefined =>
  isSettled(target.doc.state)
    ? `"${target.node.title}" is already ${target.doc.state}; it cannot change.`
    : undefined;

async function remove(
  tx: TreeTx,
  view: TreeView,
  target: Target,
  approved: boolean,
): Promise<{ readonly result: CanopyToolResult; readonly stop: readonly string[] }> {
  const dropped = dropping(view, target);
  const started = startedWork(dropped);
  if (started.length > 0 && !approved) {
    return {
      result: toolError(
        `${started.map(({ node }) => `"${node.title}"`).join(", ")} started since you called; ` +
          "call remove_node again so the user can approve stopping it.",
      ),
      stop: [],
    };
  }
  for (const { node, doc } of dropped) {
    await tx.put(PiChildDocs, childKey(view.editor.treeId, node.id), { ...doc, state: "dropped" });
  }
  const unblocked = await startReady(tx, view.editor.treeId);
  const others = dropped.length - 1;
  const lines = [
    `Removed "${target.node.title}"${others > 0 ? ` and ${others} node(s) below it` : ""}.`,
    ...(started.length > 0
      ? [`Stopped: ${started.map(({ node }) => `"${node.title}"`).join(", ")}.`]
      : []),
    ...(unblocked.length > 0
      ? [`Started: ${unblocked.map((id) => view.title(id)).join(", ")}.`]
      : []),
  ];
  return { result: toolText(lines.join("\n")), stop: started.map(({ node }) => node.id) };
}

async function move(
  tx: TreeTx,
  view: TreeView,
  target: Target,
  parentRef: string,
  key: string,
): Promise<CanopyToolResult> {
  const bare = parentRef.trim().replace(/^thread:/, "");
  const editorIsParent = bare === view.editor.id || bare === view.editor.title;
  const parent = editorIsParent ? undefined : view.below(parentRef);
  if (parent?.ok === false) return toolError(parent.error);
  const parentNode = parent?.value.node ?? view.editor;
  if (isWithin(view.members, parentNode.id, target.node.id)) {
    return toolError(`"${target.node.title}" cannot move under itself or a node below it.`);
  }
  if (parentNode.id === target.node.parentId) {
    return toolError(`"${target.node.title}" is already under "${parentNode.title}".`);
  }
  const { waitsOn, waitedOnBy } = view.links(target);
  if (waitsOn.length > 0 || waitedOnBy.length > 0) {
    const parts = [
      ...(waitsOn.length > 0
        ? [`it waits on ${waitsOn.map((id) => view.title(id)).join(", ")}`]
        : []),
      ...(waitedOnBy.length > 0
        ? [`${waitedOnBy.map((id) => view.title(id)).join(", ")} wait(s) on it`]
        : []),
    ];
    return toolError(
      `"${target.node.title}" has sibling dependencies: ${parts.join("; ")}. ` +
        "Dependencies stay between siblings: clear them with update_node first, then move it.",
    );
  }
  await tx.updateNode(target.node.id, { parentId: parentNode.id });
  await tx.put(PiChildDocs, childKey(view.editor.treeId, target.node.id), {
    ...target.doc,
    parentId: parentNode.id,
    // What is left are settled siblings; they hold nothing up under the old parent either.
    dependsOn: [],
  });
  const started = target.doc.state !== "waiting";
  if (started) {
    await tx.send({
      nodeId: target.node.id,
      requestId: `node-move:${key}`,
      kind: "prompt",
      whenBusy: "followUp",
      text: `[moved by "${view.editor.title}"] You now report to "${parentNode.title}".`,
    });
  }
  return toolText(
    `Moved "${target.node.title}" under "${parentNode.title}".` +
      (started ? " It keeps its session; its next message says so." : ""),
  );
}

/** A sibling that waits, directly or through others, on `id`. */
function waitsOn(docs: ReadonlyMap<string, PiChild>, from: string, id: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const at = stack.pop();
    if (at === undefined || seen.has(at)) continue;
    if (at === id) return true;
    seen.add(at);
    stack.push(...(docs.get(at)?.dependsOn ?? []));
  }
  return false;
}

async function update(
  tx: TreeTx,
  view: TreeView,
  target: Target,
  args: {
    readonly title?: string | undefined;
    readonly brief?: string | undefined;
    readonly dependsOn?: readonly string[] | undefined;
    readonly owns?: readonly string[] | undefined;
  },
  key: string,
): Promise<CanopyToolResult> {
  const { node, doc } = target;
  const started = doc.state !== "waiting";
  let next: PiChild = doc;
  const changed: string[] = [];
  const messages: string[] = [];

  if (args.title !== undefined && args.title !== doc.title) {
    const taken = view.children.some(
      ({ key: id, value }) =>
        id !== node.id && value.parentId === doc.parentId && value.title === args.title,
    );
    if (taken) return toolError(`A sibling of "${doc.title}" is already titled "${args.title}".`);
    await tx.updateNode(node.id, { title: args.title });
    next = { ...next, title: args.title };
    changed.push("title");
  }
  if (args.dependsOn !== undefined) {
    if (started)
      return toolError(`"${doc.title}" already started; dependsOn only gates the start.`);
    const deps: string[] = [];
    for (const ref of args.dependsOn) {
      const dep = view.below(ref);
      if (!dep.ok) return toolError(dep.error);
      if (dep.value.node.id === node.id) return toolError(`"${doc.title}" cannot wait on itself.`);
      if (dep.value.doc.parentId !== doc.parentId) {
        return toolError(`"${dep.value.node.title}" is not a sibling of "${doc.title}".`);
      }
      if (waitsOn(view.docs, dep.value.node.id, node.id)) {
        return toolError(`"${dep.value.node.title}" already waits on "${doc.title}".`);
      }
      deps.push(dep.value.node.id);
    }
    next = { ...next, dependsOn: [...new Set(deps)] };
    changed.push("dependsOn");
  }
  if (args.owns !== undefined) {
    if (!BUILD_ROLES.has(node.role)) return toolError(`"${doc.title}" is not a Build node.`);
    const had = new Set(doc.ownsGranted ?? []);
    const added = args.owns.filter((path) => !had.has(path));
    next = { ...next, ownsGranted: [...had, ...added] };
    changed.push(
      added.length === 0 ? "owns (it already owned every path)" : `owns (+${added.join(", ")})`,
    );
    if (started && added.length > 0) {
      messages.push(
        `You now also own: ${added.join(", ")}. Edit these paths as part of your brief.`,
      );
    }
  }
  if (args.brief !== undefined && args.brief !== doc.brief) {
    next = { ...next, brief: args.brief };
    changed.push("brief");
    if (started) messages.push(`Your brief changed. The whole new brief:\n\n${args.brief}`);
  }

  await tx.put(PiChildDocs, childKey(view.editor.treeId, node.id), next);
  if (messages.length > 0) {
    await tx.send({
      nodeId: node.id,
      requestId: `node-update:${key}`,
      kind: "prompt",
      whenBusy: "followUp",
      text: `[update from "${view.editor.title}"] ${messages.join("\n\n")}`,
    });
  }
  const unblocked =
    next.dependsOn === doc.dependsOn ? [] : await startReady(tx, view.editor.treeId);
  return toolText(
    [
      `Updated "${next.title}": ${changed.length > 0 ? changed.join(", ") : "nothing changed"}.`,
      ...(messages.length > 0 ? ["It started, so its next message says what changed."] : []),
      ...(unblocked.includes(node.id) ? ["It starts now."] : []),
    ].join(" "),
  );
}

export function createTreeEditTools(): CanopyTool[] {
  const removeNode = defineCanopyTool({
    name: REMOVE_NODE_TOOL_NAME,
    label: "Remove node",
    description:
      "HEAD and sub-heads only: remove a node below you that is not done, with every node below " +
      "it; their runs stop. To keep a child, move_node it first. Removing a node that started " +
      "waits for the user's approval.",
    args: RemoveNodeArgsSchema,
    replay: "safe",
    approval: async (args, call, { store }) => {
      const view = await TreeView.read(store, call.nodeId);
      if (!view.ok) return undefined;
      const target = view.value.below(args.threadId);
      if (!target.ok || startedWork(dropping(view.value, target.value)).length === 0) {
        return undefined;
      }
      return {
        callId: call.toolCallId,
        tool: REMOVE_NODE_TOOL_NAME,
        reason: REMOVE_STARTED_REASON,
        // From the call alone, so the model's retry after a late answer matches.
        detail: `${args.threadId}: ${args.reason}`,
      };
    },
    execute: async (args, call, { store, engine }) => {
      const { result, stop } = await store.transact(async (tx) => {
        const view = await TreeView.read(tx, call.nodeId);
        if (!view.ok) return { result: toolError(view.error), stop: [] };
        const target = view.value.below(args.threadId);
        if (!target.ok) return { result: toolError(target.error), stop: [] };
        const done = notDone(target.value);
        if (done !== undefined) return { result: toolError(done), stop: [] };
        return remove(tx, view.value, target.value, call.approved === true);
      });
      // Idempotent: a node that is not running ignores it, so a replay may repeat it.
      for (const nodeId of stop) await engine.abort(nodeId);
      return result;
    },
  });

  const moveNode = defineCanopyTool({
    name: MOVE_NODE_TOOL_NAME,
    label: "Move node",
    description:
      "HEAD and sub-heads only: move a node below you that is not done, with its subtree, under " +
      "a new parent: you or another node below you. A started node keeps its session and reports " +
      "to the new parent. Clear its sibling dependencies with update_node first.",
    args: MoveNodeArgsSchema,
    replay: "safe",
    execute: async (args, call, { store }) =>
      store.transact(async (tx) => {
        const view = await TreeView.read(tx, call.nodeId);
        if (!view.ok) return toolError(view.error);
        const target = view.value.below(args.threadId);
        if (!target.ok) return toolError(target.error);
        const done = notDone(target.value);
        if (done !== undefined) return toolError(done);
        return move(tx, view.value, target.value, args.parentId, callKey(call));
      }),
  });

  const updateNode = defineCanopyTool({
    name: UPDATE_NODE_TOOL_NAME,
    label: "Update node",
    description:
      "HEAD and sub-heads only: change a node below you that is not done: its title, its brief, " +
      "which siblings a node that has not started waits for, or the paths a Build node owns " +
      "(owns adds paths). A started node gets the new brief or owns as its next message.",
    args: UpdateNodeArgsSchema,
    replay: "safe",
    execute: async (args, call, { store }) =>
      store.transact(async (tx) => {
        const view = await TreeView.read(tx, call.nodeId);
        if (!view.ok) return toolError(view.error);
        const target = view.value.below(args.threadId);
        if (!target.ok) return toolError(target.error);
        const done = notDone(target.value);
        if (done !== undefined) return toolError(done);
        return update(tx, view.value, target.value, args, callKey(call));
      }),
  });

  return [removeNode, moveNode, updateNode];
}
