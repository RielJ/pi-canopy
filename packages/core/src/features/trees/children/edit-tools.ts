/**
 * `move_node` and `update_node`: a lead edits the nodes below it. `remove-node.ts` has the third
 * edit.
 *
 * - Move gives a node that has not started another place below the same lead (`move-place.ts`). A
 *   node never changes its lead: its ID starts with the lead's.
 * - Update changes the title, the brief, what must be true at the end, what a waiting node waits
 *   for, or adds owned paths. A started node gets a new brief, a new list of what must be true, or
 *   owned paths as its next message. A changed wait never changes a node's place in the tree.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { doneWhenText, idAndTitle, leadNote } from "../messages/node-texts";
import type { ThreadPatch, ThreadRecords } from "../records/thread-records";
import { type NodeOutbox, UPDATE_PREFIX } from "../sessions/node-outbox";
import {
  defineNodeTool,
  type NodeTool,
  toolError,
  type ToolOutcome,
  toolText,
} from "../tools/define-tool";
import {
  type MoveNodeArgs,
  MoveNodeArgsSchema,
  type UpdateNodeArgs,
  UpdateNodeArgsSchema,
} from "./child-args";
import type { ChildNotes } from "./child-notes";
import { moveNode } from "./move-place";
import { tooLateText, twiceText } from "./child-links";
import { isOpen } from "./child-state";
import { byThreadId, lostText, pausedBy } from "./paused";
import { patchProblem } from "./placement";
import type { ChildScheduler } from "./scheduler";
import { type Found, type OpenTarget, openTarget } from "./subtree";

type Deps = {
  readonly records: ThreadRecords;
  readonly outbox: Pick<NodeOutbox, "post">;
  readonly scheduler: ChildScheduler;
  readonly notes: Pick<ChildNotes, "clear">;
};

/** Says so when the node waits for what never comes after the edit. */
function pausedNote(records: ThreadRecords, id: ThreadId): string {
  const node = records.getThread(id);
  if (node === undefined) return "";
  const members = byThreadId(records.listThreads({ treeId: node.treeId, archived: true }));
  const paused = pausedBy(node, members);
  if (paused.length === 0) return "";
  return (
    ` It is paused, because it needs ${paused.map((dep) => lostText(node, dep)).join(", and ")}. ` +
    "Change `waitsFor` with `update_node`."
  );
}

function move(
  { records, scheduler }: Deps,
  { tree, target }: OpenTarget,
  { after, before, only }: MoveNodeArgs,
): ToolOutcome {
  const ref = before ?? after;
  const beside = ref === undefined ? undefined : tree.find(ref);
  if (ref !== undefined && beside === undefined) {
    return toolError(`No node in this tree is "${ref}". Call list_nodes for the IDs.`);
  }
  const to =
    before !== undefined && beside !== undefined
      ? { beforeId: beside.id }
      : { afterId: beside?.id ?? null };
  const moved = moveNode(records, { targetId: target.id, to, only: only === true });
  if (!moved.ok) return toolError(moved.error);
  const startsNow = scheduler.startReady(target.treeId).includes(target.id);
  return {
    ...toolText(`${moved.value}${startsNow ? " It starts now." : pausedNote(records, target.id)}`),
    afterCommit: async () => scheduler.kick(target.treeId),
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
      error: `${idAndTitle(target)} comes after no node, so \`startEarly\` says nothing.`,
    };
  }
  const needs: Record<string, string> = {};
  const waitKinds: Record<string, "all" | "one"> = {};
  for (const { node: ref, need, until } of waitsFor ?? []) {
    const node = tree.find(ref);
    if (node === undefined) {
      return { ok: false, error: `No node in this tree is "${ref}". Call list_nodes for the IDs.` };
    }
    if (node.id === target.id) {
      return { ok: false, error: `${idAndTitle(target)} cannot wait on itself.` };
    }
    if (needs[node.id] !== undefined) return { ok: false, error: twiceText(idAndTitle(node)) };
    const hasIt = target.handOvers[node.id] === "handed_over" && target.needs[node.id] === need;
    if (until === "handed_over" && !isOpen(node) && !hasIt) {
      return { ok: false, error: tooLateText(node) };
    }
    needs[node.id] = need;
    waitKinds[node.id] = until === "handed_over" ? "one" : "all";
  }
  const isEarly = startEarly ?? target.startedEarly;
  const others =
    waitsFor === undefined ? target.dependsOn.filter((id) => id !== afterId) : Object.keys(needs);
  const patch: ThreadPatch = {
    dependsOn: [...(afterId === null || isEarly ? [] : [afterId]), ...others],
    startedEarly: isEarly,
    ...(waitsFor === undefined ? {} : { needs, waitKinds }),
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
      return toolError(`A sibling of ${idAndTitle(target)} is already titled "${args.title}".`);
    }
    patch = { ...patch, title: args.title };
    changed.push("title");
  }
  if (args.waitsFor !== undefined || args.startEarly !== undefined) {
    if (started) {
      return toolError(`${idAndTitle(target)} already started; a wait only holds up the start.`);
    }
    const waits = waitsPatch(edit, args);
    if (!waits.ok) return toolError(waits.error);
    patch = { ...patch, ...waits.value };
    if (args.waitsFor !== undefined) changed.push("waitsFor");
    if (args.startEarly !== undefined) changed.push("startEarly");
  }
  if (args.owns !== undefined) {
    if (target.mode !== "build") return toolError(`${idAndTitle(target)} is not a Build node.`);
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
        from: tree.editor,
        text: messages.join("\n\n"),
      }),
    });
  }
  const unblocked = deps.scheduler.startReady(target.treeId);
  return {
    ...toolText(
      [
        `Updated ${idAndTitle({ ...target, title: args.title ?? target.title })}: ${changed.join(", ") || "nothing changed"}.`,
        ...(tells ? ["It started, so its next message says what changed."] : []),
        ...(unblocked.includes(target.id) ? ["It starts now."] : []),
      ].join(" ") + pausedNote(deps.records, target.id),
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
        "Give a node below you that has not started another place below the same lead: after a " +
        "node, before one, or after none. The nodes after it move along unless you set `only`. Its " +
        "ID and its other waits stay. To give work to another lead, remove the node and add a new " +
        "one there.",
      args: MoveNodeArgsSchema,
      execute(args, call) {
        const edit = openTarget({ records, editorId: call.threadId, ref: args.threadId });
        return edit.ok ? move(deps, edit.value, args) : toolError(edit.error);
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
