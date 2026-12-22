/**
 * `remove_node`, `move_node` and `update_node`: a lead edits the nodes below it.
 *
 * - Remove drops the node and every open node below it. Dropped is like done: it holds nothing up
 *   and never starts. Their runs stop.
 * - Move changes the parent. A started node keeps its session and reports to the new parent.
 *   Dependencies are between siblings only, so a node with an open one moves only after
 *   `update_node` clears it.
 * - Update changes the title, the brief, what a waiting node depends on, or adds owned paths. A
 *   started node gets a new brief or owned paths as its next message.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ThreadPatch, ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import {
  defineNodeTool,
  type NodeTool,
  type NodeToolCall,
  toolError,
  type ToolOutcome,
  toolText,
} from "../tools/define-tool";
import {
  MoveNodeArgsSchema,
  RemoveNodeArgsSchema,
  type UpdateNodeArgs,
  UpdateNodeArgsSchema,
} from "./child-args";
import type { ChildNotes } from "./child-notes";
import { isOpen, stateName } from "./child-state";
import type { ChildScheduler } from "./scheduler";
import { type Found, readSubtree, type Subtree } from "./subtree";

type Deps = {
  readonly records: ThreadRecords;
  readonly outbox: Pick<NodeOutbox, "post">;
  readonly scheduler: ChildScheduler;
  readonly notes: Pick<ChildNotes, "clear">;
  readonly sessions: Pick<NodeSessions, "stopRun">;
  /** Ends what removed nodes wait on. Runs in the transaction that drops them. */
  readonly onDropped: (ids: readonly ThreadId[]) => void;
};

type Edit = { readonly tree: Subtree; readonly target: ThreadRecord };

/** The open node a call names; a done or dropped one cannot change. */
function openTarget(deps: Deps, call: NodeToolCall, ref: string): Found<Edit> {
  const tree = readSubtree({ records: deps.records, editorId: call.threadId });
  if (!tree.ok) return tree;
  const target = tree.value.below(ref);
  if (!target.ok) return target;
  if (!isOpen(target.value)) {
    const { title } = target.value;
    return {
      ok: false,
      error: `"${title}" is already ${stateName(target.value)}; it cannot change.`,
    };
  }
  return { ok: true, value: { tree: tree.value, target: target.value } };
}

function remove(deps: Deps, { tree, target }: Edit): ToolOutcome {
  const { records, scheduler, sessions, onDropped } = deps;
  const dropped = tree.members.filter(
    (thread) => isOpen(thread) && tree.isWithin(thread.id, target.id),
  );
  for (const { id } of dropped) records.updateThread({ id, patch: { lifecycle: "dropped" } });
  onDropped(dropped.map(({ id }) => id));
  const stopped = dropped.filter((thread) => thread.lifecycle === "active").map(({ id }) => id);
  const unblocked = scheduler.startReady(target.treeId);
  const others = dropped.length - 1;
  return {
    ...toolText(
      [
        `Removed "${target.title}"${others > 0 ? ` and ${others} node(s) below it` : ""}.`,
        ...(stopped.length > 0 ? [`Stopped: ${tree.titles(stopped)}.`] : []),
        ...(unblocked.length > 0 ? [`Started: ${tree.titles(unblocked)}.`] : []),
      ].join("\n"),
    ),
    async afterCommit() {
      scheduler.kick(target.treeId);
      await Promise.all(stopped.map((id) => sessions.stopRun(id)));
    },
  };
}

function move(deps: Deps, { tree, target }: Edit, parentRef: string, key: string): ToolOutcome {
  const parent = tree.at(parentRef);
  if (!parent.ok) return toolError(parent.error);
  const { id: parentId, title: parentTitle } = parent.value;
  if (tree.isWithin(parentId, target.id)) {
    return toolError(`"${target.title}" cannot move under itself or a node below it.`);
  }
  if (parentId === target.parentId) {
    return toolError(`"${target.title}" is already under "${parentTitle}".`);
  }
  if (!isOpen(parent.value)) {
    return toolError(`"${parentTitle}" is already ${stateName(parent.value)}.`);
  }
  const { waitsOn, waitedOnBy } = tree.links(target);
  if (waitsOn.length > 0 || waitedOnBy.length > 0) {
    const parts = [
      ...(waitsOn.length > 0 ? [`it waits on ${tree.titles(waitsOn)}`] : []),
      ...(waitedOnBy.length > 0 ? [`${tree.titles(waitedOnBy)} wait(s) on it`] : []),
    ];
    return toolError(
      `"${target.title}" has sibling dependencies: ${parts.join("; ")}. Dependencies stay ` +
        "between siblings: clear them with update_node first, then move it.",
    );
  }
  // What is left in `dependsOn` are settled siblings; they hold nothing up.
  deps.records.updateThread({ id: target.id, patch: { parentId, dependsOn: [] } });
  const started = target.lifecycle === "active";
  if (started) {
    deps.outbox.post({
      key: `node-move:${key}`,
      threadId: target.id,
      text: `[moved by "${tree.editor.title}"] You now report to "${parentTitle}".`,
    });
  }
  return {
    ...toolText(
      `Moved "${target.title}" under "${parentTitle}".` +
        (started ? " It keeps its session; its next message says so." : ""),
    ),
    afterCommit: async () => deps.scheduler.kick(target.treeId),
  };
}

/** The sibling ids a waiting node will depend on. */
function newDeps({ tree, target }: Edit, refs: readonly string[]): Found<readonly string[]> {
  const ids: string[] = [];
  for (const ref of refs) {
    const dep = tree.below(ref);
    if (!dep.ok) return dep;
    const { id, title, parentId } = dep.value;
    if (id === target.id) return { ok: false, error: `"${title}" cannot wait on itself.` };
    if (parentId !== target.parentId) {
      return { ok: false, error: `"${title}" is not a sibling of "${target.title}".` };
    }
    if (tree.waitsOn(id, target.id)) {
      return { ok: false, error: `"${title}" already waits on "${target.title}".` };
    }
    ids.push(id);
  }
  return { ok: true, value: ids };
}

function update(deps: Deps, edit: Edit, args: UpdateNodeArgs, key: string): ToolOutcome {
  const { tree, target } = edit;
  const started = target.lifecycle === "active";
  let patch: ThreadPatch = {};
  const changed: string[] = [];
  const messages: string[] = [];

  if (args.title !== undefined && args.title !== target.title) {
    const taken = tree.members.some(
      (other) =>
        other.id !== target.id && other.parentId === target.parentId && other.title === args.title,
    );
    if (taken) {
      return toolError(`A sibling of "${target.title}" is already titled "${args.title}".`);
    }
    patch = { ...patch, title: args.title };
    changed.push("title");
  }
  if (args.dependsOn !== undefined) {
    if (started) {
      return toolError(`"${target.title}" already started; dependsOn only gates the start.`);
    }
    const dependsOn = newDeps(edit, args.dependsOn);
    if (!dependsOn.ok) return toolError(dependsOn.error);
    patch = { ...patch, dependsOn: dependsOn.value };
    changed.push("dependsOn");
  }
  if (args.owns !== undefined) {
    if (target.mode !== "build") return toolError(`"${target.title}" is not a Build node.`);
    const added = [...new Set(args.owns)].filter((path) => !target.owns.includes(path));
    patch = { ...patch, owns: [...target.owns, ...added] };
    changed.push(
      added.length === 0 ? "owns (it already owned every path)" : `owns (+${added.join(", ")})`,
    );
    if (added.length > 0) {
      messages.push(
        `You now also own: ${added.join(", ")}. Edit these paths as part of your brief.`,
      );
    }
  }
  if (args.brief !== undefined && args.brief !== target.brief) {
    patch = { ...patch, brief: args.brief };
    changed.push("brief");
    messages.push(`Your brief changed. The whole new brief:\n\n${args.brief}`);
  }

  const tells = started && messages.length > 0;
  // Changed work needs a new report before the node is done.
  deps.records.updateThread({
    id: target.id,
    patch: tells ? { ...patch, reportedAt: null } : patch,
  });
  if (tells) {
    deps.notes.clear(target.id);
    deps.outbox.post({
      key: `node-update:${key}`,
      threadId: target.id,
      text: `[update from "${tree.editor.title}"] ${messages.join("\n\n")}`,
    });
  }
  const unblocked = deps.scheduler.startReady(target.treeId);
  return {
    ...toolText(
      [
        `Updated "${args.title ?? target.title}": ${changed.join(", ") || "nothing changed"}.`,
        ...(tells ? ["It started, so its next message says what changed."] : []),
        ...(unblocked.includes(target.id) ? ["It starts now."] : []),
      ].join(" "),
    ),
    afterCommit: async () => deps.scheduler.kick(target.treeId),
  };
}

export function createEditTools(deps: Deps): {
  readonly remove_node: NodeTool;
  readonly move_node: NodeTool;
  readonly update_node: NodeTool;
} {
  return {
    remove_node: defineNodeTool({
      name: "remove_node",
      description:
        "Remove a node below you that is not done, with every open node below it; their runs " +
        "stop. To keep a child of it, move_node that child first.",
      args: RemoveNodeArgsSchema,
      execute(args, call) {
        const edit = openTarget(deps, call, args.threadId);
        return edit.ok ? remove(deps, edit.value) : toolError(edit.error);
      },
    }),
    move_node: defineNodeTool({
      name: "move_node",
      description:
        "Move a node below you that is not done, with the nodes below it, under a new parent: " +
        "you or another node below you. A started node keeps its session and reports to the new " +
        "parent. Clear its sibling dependencies with update_node first.",
      args: MoveNodeArgsSchema,
      execute(args, call) {
        const edit = openTarget(deps, call, args.threadId);
        return edit.ok ? move(deps, edit.value, args.parentId, call.key) : toolError(edit.error);
      },
    }),
    update_node: defineNodeTool({
      name: "update_node",
      description:
        "Change a node below you that is not done: its title, its brief, which siblings a node " +
        "that has not started waits for, or the paths a Build node owns (owns adds paths). A " +
        "started node gets the new brief or owns as its next message.",
      args: UpdateNodeArgsSchema,
      execute(args, call) {
        const edit = openTarget(deps, call, args.threadId);
        return edit.ok ? update(deps, edit.value, args, call.key) : toolError(edit.error);
      },
    }),
  };
}
