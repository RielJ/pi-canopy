/**
 * Tree edits: the HEAD and sub-heads of a HEAD-led feature list, remove, move and update the nodes
 * below them (`tree-edit-tools.ts`). `tree-scope.ts` decides who may edit what; this file writes.
 *
 * - Remove drops the node and every unsettled node below it (`removeSubtreeInTx`). Done nodes below
 *   it stay Done. To keep a child, move it out first.
 * - Move takes the node out of its old parent's fork group (settling that group if the node was its
 *   last open branch) and into the new parent's open group, so the new parent judges it and gets its
 *   summary. A draft follows FR-P1: it waits for a Build parent, not for the parent it left. A
 *   started node keeps its branch and worktree; only the node it reports to changes.
 * - Update changes the title, the dependencies of a draft, or the brief. A draft starts from the new
 *   brief; a started node gets a pointer to it and a short line diff as its next message
 *   (`brief-change.ts`): the brief itself is in `canopy_context`.
 */
import { agentRole } from "@pi-canopy/shared/threads/thread-role";
import { applyAgentFor } from "@/features/runs/agent-for";
import type { Context } from "@earendil-works/chord/context";
import type {
  SubmissionDraft,
  ToolExecutionApi,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import type { UpdateNodeArgs } from "@pi-canopy/shared/threads/agent-tools";
import { formatDependsOnError } from "@pi-canopy/shared/threads/dependencies";
import { isSettledLifecycle } from "@pi-canopy/shared/threads/fork-group";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { FEATURE_NODE_ANCHOR_ENTRY } from "@/features/feature-roots/launch/feature-launch";
import { checkDependsOn } from "../dependencies";
import type { PlanStore } from "@/features/plans/plan-store";
import { nodeOwns, ownsOf, ownsViewOf } from "@/features/runs/owns-guard";
import { ownedPathsOverlap, ownsWithGranted } from "@pi-canopy/shared/threads/plan-structure";
import { briefUpdateMessage } from "./brief-change";
import { joinOpenGroup } from "../forks/fork-groups";
import { settleInTx } from "../lifecycle/lifecycle";
import type { LifecycleService } from "../lifecycle/lifecycle-service";
import { ForksDocs, ThreadDocs } from "../thread-docs";
import type { ProjectedThread, ThreadProjection } from "../views/projection";
import { closedTreeMessage, closedTreeOf } from "../views/views";
import {
  descendantsOf,
  editableNode,
  moveTarget,
  resolveRef,
  type Scoped,
  treeEditor,
} from "./tree-scope";

/** Request-id prefix of the nudge a node gets when its brief changes (tree metrics read it). */
export const BRIEF_UPDATE_REQUEST_PREFIX = "brief-update:";

/** Request-id prefix of the message a started node gets when its parent widens its owns. */
export const OWNS_GRANT_REQUEST_PREFIX = "owns-grant:";

/** The message a started node gets when `editor` adds `paths` to its owns. */
export function ownsGrantMessage(input: {
  editor: string;
  paths: readonly string[];
  shared: readonly { path: string; owner: string }[];
}): string {
  const lines = [
    `[owns update from "${input.editor}"] You now also own: ${input.paths.join(", ")}. ` +
      "Edit these paths as part of your brief; finish no longer lists them as outside your owns.",
  ];
  for (const { path, owner } of input.shared) {
    lines.push(
      `${path} is shared with ${owner}; your writes there warn it and its writes warn you.`,
    );
  }
  return lines.join("\n");
}

export type TreeEditApi = Pick<ToolExecutionApi, "commit" | "conversation">;

export type TreeEdits = {
  list(editorId: string): Scoped<string>;
  /** Whether removing `ref` stops work that started; false when the call would be refused. */
  removeStopsWork(editorId: string, ref: string): boolean;
  remove(input: { editorId: string; ref: string; reason: string }): Promise<Scoped<string>>;
  move(input: {
    editorId: string;
    ref: string;
    parentRef: string;
    api: TreeEditApi;
  }): Promise<Scoped<string>>;
  update(input: {
    editorId: string;
    args: UpdateNodeArgs;
    callId: string;
    api: TreeEditApi;
  }): Promise<Scoped<string>>;
};

function failed(message: string): Scoped<never> {
  return { ok: false, message };
}

function done(text: string): Scoped<string> {
  return { ok: true, value: text };
}

/** The unsettled nodes below `node`, parents first. */
function openBelow(
  projection: Pick<ThreadProjection, "thread" | "threads">,
  node: ProjectedThread,
) {
  return descendantsOf(projection, node.id).filter(
    (below) => !isSettledLifecycle(below.doc.lifecycle),
  );
}

/** Ids from the editor down to the HEAD, starting at `parentId`. */
function ancestorIds(projection: Pick<ThreadProjection, "thread">, parentId: string | null) {
  const ids: string[] = [];
  for (let id = parentId; id !== null && !ids.includes(id);) {
    ids.push(id);
    id = projection.thread(id)?.doc.parentId ?? null;
  }
  return ids;
}

/**
 * Why moving `node` under `parent` would break a dependency, or null. After the move no ancestor
 * may wait for the node's subtree (it would wait for its own descendants), and the subtree may wait
 * for no ancestor except a Build parent it builds on (FR-P1).
 */
function dependencyConflict(
  projection: Pick<ThreadProjection, "thread" | "threads">,
  node: ProjectedThread,
  parent: ProjectedThread,
  nodeDependsOn: readonly string[],
): string | null {
  const subtree = [node, ...descendantsOf(projection, node.id)];
  const inSubtree = new Set(subtree.map(({ id }) => id));
  const ancestors = ancestorIds(projection, parent.id);
  for (const id of ancestors) {
    const ancestor = projection.thread(id);
    const waits = ancestor?.doc.dependsOn.find((dep) => inSubtree.has(dep));
    if (ancestor !== undefined && waits !== undefined) {
      return `"${ancestor.doc.title}" waits for ${waits}, so it cannot sit above it.`;
    }
  }
  const above = new Set(ancestors);
  for (const member of subtree) {
    const deps = member.id === node.id ? nodeDependsOn : member.doc.dependsOn;
    for (const dep of deps) {
      if (!above.has(dep)) continue;
      // FR-P1: a draft waits for its Build parent.
      if (member.id === node.id && dep === parent.id && parent.doc.mode === "build") continue;
      const title = projection.thread(dep)?.doc.title ?? dep;
      return `"${member.doc.title}" waits for "${title}", which would sit above it. Update its dependsOn first.`;
    }
  }
  return null;
}

/** A draft's dependencies after it moves from `from` to `to` (FR-P1: it waits for a Build parent). */
function movedDependsOn(doc: ThreadDoc, from: ProjectedThread | undefined, to: ProjectedThread) {
  if (doc.lifecycle !== "draft") return doc.dependsOn;
  const kept = doc.dependsOn.filter((dep) => from?.doc.mode !== "build" || dep !== from.id);
  if (to.doc.mode !== "build" || to.doc.kind === "head" || kept.includes(to.id)) return kept;
  return [to.id, ...kept];
}

/** What `update_node` tells the editor it changed. */
function updateText(input: {
  title: string;
  args: UpdateNodeArgs;
  dependsOn: readonly string[] | undefined;
  grant:
    | { added: readonly string[]; shared: readonly { path: string; owner: string }[] }
    | undefined;
  started: boolean;
}): string {
  const { args, grant, started } = input;
  const owns = (added: readonly string[]) =>
    added.length === 0
      ? "owns (it already owned every path)"
      : `owns (+${added.join(", ")}${started ? "; its next message says so" : ""})`;
  const changed = [
    args.title === undefined ? null : "title",
    input.dependsOn === undefined ? null : "dependsOn",
    grant === undefined ? null : owns(grant.added),
    args.brief === undefined
      ? null
      : started
        ? "brief (its next message says what changed)"
        : "brief",
  ].filter((part) => part !== null);
  const shared = grant?.shared ?? [];
  const sharedText =
    shared.length === 0
      ? ""
      : ` Shared, not moved: ${shared.map(({ path, owner }) => `${path} with ${owner}`).join("; ")}. A write by either warns the other.`;
  return `Updated "${input.title}": ${changed.join(", ")}.${sharedText}`;
}

function label(projection: Pick<ThreadProjection, "status">, node: ProjectedThread): string {
  const status = projection.status(node.id)?.kind ?? "idle";
  const mode = node.doc.kind === "head" ? "head" : node.doc.mode;
  const waits =
    node.doc.dependsOn.length === 0 ? "" : `, waits for ${node.doc.dependsOn.join(", ")}`;
  return `thread:${node.id} "${node.doc.title}" (${mode}, ${status.replaceAll("_", " ")}${waits})`;
}

export function createTreeEdits({
  projection,
  lifecycle,
  plans,
  context,
  rollUpTool,
  now = Date.now,
}: {
  projection: ThreadProjection;
  lifecycle: () => Pick<LifecycleService, "removeSubtree">;
  /** Plan owns, for naming the nodes a granted path is shared with. */
  plans?: () => Pick<PlanStore, "get">;
  context: Context;
  rollUpTool?: ToolRegistration;
  now?: () => number;
}): TreeEdits {
  const known = (id: string) => projection.thread(id);

  /**
   * The paths `node` does not own yet out of `paths`, and the other live owners they overlap.
   * Only a Build node owns paths.
   */
  function ownsGrant(
    node: ProjectedThread,
    paths: readonly string[],
  ): Scoped<{ added: string[]; shared: { path: string; owner: string }[] }> {
    if (node.doc.mode !== "build" || node.doc.kind === "head") {
      return failed(`"${node.doc.title}" is not a Build node; only Build nodes own paths.`);
    }
    const view = ownsViewOf(projection, plans?.());
    const own = ownsOf(view, { ...node.doc, id: node.id });
    const added = ownsWithGranted({ planned: [], granted: paths }).filter(
      (path) => !own.some((owned) => owned === path || path.startsWith(`${owned}/`)),
    );
    const others = nodeOwns(view, node.id)?.others ?? [];
    const shared = others
      .filter(({ path }) => added.some((grant) => ownedPathsOverlap(grant, path)))
      .map(({ ownerId, path }) => ({
        path,
        owner: `thread:${ownerId} "${known(ownerId)?.doc.title ?? ownerId}"`,
      }));
    return { ok: true, value: { added, shared } };
  }

  /** The editor and the node it edits; nothing in a closed tree changes (remove, move, update). */
  function target(editorId: string, ref: string) {
    const editor = treeEditor(projection, editorId);
    if (!editor.ok) return editor;
    const closed = closedTreeOf(projection, editor.value);
    if (closed !== undefined) return failed(closedTreeMessage(closed));
    const node = editableNode(projection, editor.value, ref);
    if (!node.ok) return node;
    return { ok: true as const, value: { editor: editor.value, node: node.value } };
  }

  return {
    list(editorId) {
      const editor = treeEditor(projection, editorId);
      if (!editor.ok) return editor;
      const lines = [`${label(projection, editor.value)} (you)`];
      const depth = new Map([[editor.value.id, 0]]);
      for (const node of descendantsOf(projection, editor.value.id)) {
        const level = (depth.get(node.doc.parentId ?? "") ?? 0) + 1;
        depth.set(node.id, level);
        lines.push(`${"  ".repeat(level)}${label(projection, node)}`);
      }
      return done(lines.join("\n"));
    },

    removeStopsWork(editorId, ref) {
      const found = target(editorId, ref);
      if (!found.ok) return false;
      const { node } = found.value;
      return [node, ...openBelow(projection, node)].some(({ doc }) => doc.lifecycle === "active");
    },

    async remove({ editorId, ref, reason }) {
      const found = target(editorId, ref);
      if (!found.ok) return found;
      const { node } = found.value;
      const below = openBelow(projection, node).map(({ id }) => id);
      const outcome = await lifecycle().removeSubtree({ threadId: node.id, reason, below });
      if (outcome.kind !== "changed") return failed(outcome.message);
      const others = outcome.dropped.length - 1;
      return done(
        `Removed "${node.doc.title}"${others > 0 ? ` and ${others} node(s) below it` : ""}.`,
      );
    },

    async move({ editorId, ref, parentRef, api }) {
      const found = target(editorId, ref);
      if (!found.ok) return found;
      const { editor, node } = found.value;
      const parent = moveTarget(projection, editor, node, parentRef);
      if (!parent.ok) return parent;
      const to = parent.value;
      if (node.doc.parentId === to.id) return done(`"${node.doc.title}" is already under it.`);
      const from = node.doc.parentId === null ? undefined : known(node.doc.parentId);
      const dependsOn = movedDependsOn(node.doc, from, to);
      const conflict = dependencyConflict(projection, node, to, dependsOn);
      if (conflict !== null) return failed(conflict);
      const fromHandle =
        from === undefined ? undefined : await api.conversation(from.conversationId, context);
      return api.commit(async (tx): Promise<Scoped<string>> => {
        // A draft parent has no entries yet; its fork group anchors on a bookkeeping one, as Launch does.
        const latest =
          (await tx.latestEntryId(to.conversationId)) ??
          (
            await tx.appendEntry(to.conversationId, {
              kind: FEATURE_NODE_ANCHOR_ENTRY,
              data: { threadId: to.id },
            })
          ).id;
        const row = await tx.doc(ThreadDocs, node.id, node.doc);
        const oldGroupId = row.forkGroupId;
        if (from !== undefined && oldGroupId !== null) {
          const forks = await tx.doc(ForksDocs, from.conversationId);
          const group = forks.groups.find(({ id }) => id === oldGroupId);
          const at = group?.branchIds.indexOf(node.id) ?? -1;
          if (group !== undefined && at >= 0) group.branchIds.splice(at, 1);
          if (
            group?.state === "open" &&
            group.branchIds.length === 0 &&
            group.split === undefined
          ) {
            group.state = "cancelled";
          }
        }
        const group = joinOpenGroup(await tx.doc(ForksDocs, to.conversationId), {
          parentId: to.id,
          branchId: node.id,
          latestEntryId: String(latest),
          now: now(),
        });
        row.parentId = to.id;
        row.forkGroupId = group.id;
        row.dependsOn = [...dependsOn];
        // Tree-roles FR-T3: a move can make the node and its subtree sub-heads or helpers.
        const moved = (id: string) => (id === node.id ? row : projection.thread(id)?.doc);
        for (const each of [node, ...descendantsOf(projection, node.id)]) {
          const doc = moved(each.id);
          if (doc === undefined) continue;
          await applyAgentFor(tx, each.conversationId, { ...agentRole(doc, moved) });
        }
        if (fromHandle !== undefined && oldGroupId !== null) {
          // The node was the old group's last open branch: the group settles as a drop would.
          await settleInTx(tx, {
            parent: fromHandle,
            groupId: oldGroupId,
            known,
            now: now(),
            ...(rollUpTool === undefined ? {} : { rollUpTool }),
          });
        }
        return done(`Moved "${node.doc.title}" under "${to.doc.title}".`);
      }, context);
    },

    async update({ editorId, args, callId, api }) {
      const found = target(editorId, args.threadId);
      if (!found.ok) return found;
      const { editor, node } = found.value;
      const started = node.doc.lifecycle !== "draft";
      let dependsOn: string[] | undefined;
      if (args.dependsOn !== undefined) {
        if (started) {
          return failed(`"${node.doc.title}" already started; dependsOn only gates the start.`);
        }
        const tree = projection
          .threads()
          .filter(({ doc }) => doc.rootId === node.doc.rootId && doc.deletedAt === undefined);
        dependsOn = [];
        for (const ref of args.dependsOn) {
          const dep = resolveRef(tree, ref);
          if (!dep.ok) return dep;
          dependsOn.push(dep.value.id);
        }
        const check = checkDependsOn({
          projection,
          thread: { id: node.id, rootId: node.doc.rootId },
          dependsOn,
        });
        if (!check.ok) return failed(formatDependsOnError(check.error));
      }
      const grant = args.owns === undefined ? undefined : ownsGrant(node, args.owns);
      if (grant !== undefined && !grant.ok) return grant;
      const added = grant?.value.added ?? [];
      const shared = grant?.value.shared ?? [];
      const conversation =
        started && (args.brief !== undefined || added.length > 0)
          ? await api.conversation(node.conversationId, context)
          : undefined;
      await api.commit(async (tx) => {
        const row = await tx.doc(ThreadDocs, node.id, node.doc);
        if (args.title !== undefined) row.title = args.title;
        if (dependsOn !== undefined) row.dependsOn = dependsOn;
        if (added.length > 0) {
          row.ownsGranted = [...(row.ownsGranted ?? []), ...added];
          await conversation?.submit(tx, {
            type: "input",
            content: ownsGrantMessage({ editor: editor.doc.title, paths: added, shared }),
            requestId: `${OWNS_GRANT_REQUEST_PREFIX}${node.id}:${callId}`,
          } satisfies SubmissionDraft);
        }
        if (args.brief === undefined) return;
        const before = row.brief;
        row.brief = args.brief;
        await conversation?.submit(tx, {
          type: "input",
          content: briefUpdateMessage({ editor: editor.doc.title, before, after: args.brief }),
          requestId: `${BRIEF_UPDATE_REQUEST_PREFIX}${node.id}:${callId}`,
        } satisfies SubmissionDraft);
      }, context);
      return done(
        updateText({
          title: args.title ?? node.doc.title,
          args,
          dependsOn,
          grant: grant?.value,
          started,
        }),
      );
    },
  };
}
