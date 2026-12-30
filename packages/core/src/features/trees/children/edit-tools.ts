/**
 * `move_node` and `update_node`: a lead edits the nodes below it. `remove-node.ts` has the third
 * edit.
 *
 * - Move changes the parent. A started node keeps its session and reports to the new parent.
 *   Dependencies are between siblings only, so a node with an open one moves only after
 *   `update_node` clears it.
 * - Update changes the title, the brief, what must be true at the end, what a waiting node waits
 *   for, or adds owned paths. A started node gets a new brief, a new list of what must be true, or
 *   owned paths as its next message. A changed wait never changes a node's place in the tree.
 */
import { doneWhenText, leadNote } from "../messages/node-texts";
import type { ThreadPatch, ThreadRecords } from "../records/thread-records";
import { type NodeOutbox, UPDATE_PREFIX } from "../sessions/node-outbox";
import {
  defineNodeTool,
  type NodeTool,
  toolError,
  type ToolOutcome,
  toolText,
} from "../tools/define-tool";
import { MoveNodeArgsSchema, type UpdateNodeArgs, UpdateNodeArgsSchema } from "./child-args";
import type { ChildNotes } from "./child-notes";
import { isOpen, stateName } from "./child-state";
import { patchProblem } from "./placement";
import type { ChildScheduler } from "./scheduler";
import { type Found, type OpenTarget, openTarget } from "./subtree";

type Deps = {
  readonly records: ThreadRecords;
  readonly outbox: Pick<NodeOutbox, "post">;
  readonly scheduler: ChildScheduler;
  readonly notes: Pick<ChildNotes, "clear">;
};

function move(
  deps: Deps,
  { tree, target }: OpenTarget,
  parentRef: string,
  key: string,
): ToolOutcome {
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
      text: leadNote({
        kind: "moved by",
        title: tree.editor.title,
        text: `You now report to "${parentTitle}".`,
      }),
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

/** What a node that has not started waits for after the edit. Its place stays. */
function waitsPatch(
  { tree, target }: OpenTarget,
  { waitsFor, startEarly }: Pick<UpdateNodeArgs, "waitsFor" | "startEarly">,
): Found<ThreadPatch> {
  const { afterId } = target;
  if (startEarly !== undefined && afterId === null) {
    return {
      ok: false,
      error: `"${target.title}" comes after no node, so \`startEarly\` says nothing.`,
    };
  }
  const needs: Record<string, string> = {};
  for (const { node: ref, need } of waitsFor ?? []) {
    const node = tree.find(ref);
    if (node === undefined) {
      return { ok: false, error: `No node in this tree is "${ref}". Call list_nodes for the IDs.` };
    }
    if (node.id === target.id) {
      return { ok: false, error: `"${target.title}" cannot wait on itself.` };
    }
    needs[node.id] = need;
  }
  const isEarly = startEarly ?? target.startedEarly;
  const others =
    waitsFor === undefined ? target.dependsOn.filter((id) => id !== afterId) : Object.keys(needs);
  const patch: ThreadPatch = {
    dependsOn: [...(afterId === null || isEarly ? [] : [afterId]), ...others],
    startedEarly: isEarly,
    ...(waitsFor === undefined ? {} : { needs }),
  };
  const problem = patchProblem(tree.members, new Map([[target.id, patch]]));
  return problem === undefined ? { ok: true, value: patch } : { ok: false, error: problem };
}

function update(deps: Deps, edit: OpenTarget, args: UpdateNodeArgs, key: string): ToolOutcome {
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
  if (args.waitsFor !== undefined || args.startEarly !== undefined) {
    if (started) {
      return toolError(`"${target.title}" already started; a wait only holds up the start.`);
    }
    const waits = waitsPatch(edit, args);
    if (!waits.ok) return toolError(waits.error);
    patch = { ...patch, ...waits.value };
    if (args.waitsFor !== undefined) changed.push("waitsFor");
    if (args.startEarly !== undefined) changed.push("startEarly");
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
  if (args.doneWhen !== undefined && args.doneWhen.join("\n") !== target.doneWhen.join("\n")) {
    patch = { ...patch, doneWhen: args.doneWhen };
    changed.push("doneWhen");
    messages.push(
      args.doneWhen.length === 0
        ? "The list of what must be true at the end is gone. Go by your brief."
        : `What must be true at the end changed. ${doneWhenText(args.doneWhen)}`,
    );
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
      key: `${UPDATE_PREFIX}${key}`,
      threadId: target.id,
      text: leadNote({
        kind: "update from",
        title: tree.editor.title,
        text: messages.join("\n\n"),
      }),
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
  readonly move_node: NodeTool;
  readonly update_node: NodeTool;
} {
  const { records } = deps;
  return {
    move_node: defineNodeTool({
      name: "move_node",
      description:
        "Move a node below you that is not done, with the nodes below it, under a new parent: " +
        "you or another node below you. A started node keeps its session and reports to the new " +
        "parent. Clear its sibling dependencies with update_node first.",
      args: MoveNodeArgsSchema,
      execute(args, call) {
        const edit = openTarget({ records, editorId: call.threadId, ref: args.threadId });
        return edit.ok ? move(deps, edit.value, args.parentId, call.key) : toolError(edit.error);
      },
    }),
    update_node: defineNodeTool({
      name: "update_node",
      description:
        "Change a node below you that is not done: its title, its brief, what must be true at the " +
        "end, which nodes a node that has not started waits for, or the paths a Build node owns " +
        "(owns adds paths). A started node gets the new brief, doneWhen or owns as its next " +
        "message.",
      args: UpdateNodeArgsSchema,
      execute(args, call) {
        const edit = openTarget({ records, editorId: call.threadId, ref: args.threadId });
        return edit.ok ? update(deps, edit.value, args, call.key) : toolError(edit.error);
      },
    }),
  };
}
