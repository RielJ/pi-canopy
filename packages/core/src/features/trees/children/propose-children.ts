/**
 * `propose_children`: a lead adds children below itself. Their records, and the start of the ones
 * with nothing to wait for, commit with the call.
 */
import { randomUUID } from "node:crypto";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ThreadRecords } from "../records/thread-records";
import type { ThreadRole } from "../roles/roles";
import { defineLoadingTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import {
  type ProposedChild,
  ProposeChildrenArgsSchema,
  ProposeProfiledChildrenArgsSchema,
} from "./child-args";
import type { ChildSettings } from "./child-settings";
import type { ChildScheduler } from "./scheduler";
import { WAVE_CAP } from "./start-ready";
import { type Found, readSubtree } from "./subtree";

const roleOf = (child: ProposedChild): ThreadRole => (child.lead === true ? "lead" : child.mode);

/** The call's children ordered so each comes after the ones it depends on; cycles are refused. */
function creationOrder(children: readonly ProposedChild[]): Found<readonly number[]> {
  const order: number[] = [];
  const placed = new Set<number>();
  while (order.length < children.length) {
    const next = children.findIndex(
      (child, index) =>
        !placed.has(index) && (child.dependsOn ?? []).every((need) => placed.has(need)),
    );
    if (next === -1) {
      const stuck = children.filter((_, index) => !placed.has(index)).map((child) => child.title);
      return { ok: false, error: `These children wait on each other: ${stuck.join(", ")}.` };
    }
    placed.add(next);
    order.push(next);
  }
  return { ok: true, value: order };
}

export function createProposeChildrenTool({
  records,
  scheduler,
  settings,
  hasProfiles,
}: {
  records: ThreadRecords;
  scheduler: ChildScheduler;
  settings: ChildSettings;
  /** Whether the harness has agent definitions; without them the tool has no `profile`. */
  hasProfiles: boolean;
}): NodeTool {
  return defineLoadingTool({
    name: "propose_children",
    description:
      "Split your work into child nodes below you. Each child gets its brief as its first " +
      "message and starts as soon as the children it depends on are done, at most " +
      `${WAVE_CAP} at a time in this tree. Children report back when done; end your turn after ` +
      "this call to wait for them.",
    args: hasProfiles ? ProposeProfiledChildrenArgsSchema : ProposeChildrenArgsSchema,
    load: ({ children }, threadId) => settings.load(children, threadId),
    execute({ children }, { threadId }, runSettings) {
      const tree = readSubtree({ records, editorId: threadId });
      if (!tree.ok) return toolError(tree.error);
      const { editor, members } = tree.value;
      const mine = new Map(
        members.filter((node) => node.parentId === editor.id).map((node) => [node.title, node.id]),
      );
      const taken = children.filter((child) => mine.has(child.title));
      if (taken.length > 0) {
        return toolError(
          `You already have children titled ${taken.map(({ title }) => `"${title}"`).join(", ")}. ` +
            "Pick new titles, or use update_node on the existing ones.",
        );
      }
      for (const [index, child] of children.entries()) {
        if (child.dependsOn?.includes(index) === true) {
          return toolError(`"${child.title}" cannot wait on itself.`);
        }
        const outside = child.dependsOn?.find((dep) => dep >= children.length);
        if (outside !== undefined) {
          return toolError(`"${child.title}": this call has no child at index ${outside}.`);
        }
        const unknown = child.dependsOnTitles?.find((title) => !mine.has(title));
        if (unknown !== undefined) {
          return toolError(
            `"${child.title}": none of your earlier children is titled "${unknown}".`,
          );
        }
      }
      const order = creationOrder(children);
      if (!order.ok) return toolError(order.error);

      const ids: ThreadId[] = children.map(() => randomUUID());
      const idAt = (index: number): ThreadId[] => ids.slice(index, index + 1);
      let next = members.reduce((max, node) => Math.max(max, node.order + 1), 0);
      for (const index of order.value) {
        const child = children[index];
        const id = ids[index];
        if (child === undefined || id === undefined) continue;
        records.createThread({
          id,
          treeId: editor.treeId,
          parentId: editor.id,
          kind: "fork",
          title: child.title,
          mode: child.mode,
          role: roleOf(child),
          lifecycle: "draft",
          brief: child.brief,
          order: next,
          owns: child.owns ?? [],
          runSettings: runSettings[index] ?? {},
          dependsOn: [
            ...(child.dependsOnTitles ?? []).flatMap((title) => mine.get(title) ?? []),
            ...(child.dependsOn ?? []).flatMap(idAt),
          ],
        });
        next += 1;
      }
      const started = new Set(scheduler.startReady(editor.treeId));

      const after = readSubtree({ records, editorId: threadId });
      const lines = children.map((child, index) => {
        const id = ids[index] ?? "?";
        const record = records.getThread(id);
        const waits = after.ok && record !== undefined ? after.value.links(record).waitsOn : [];
        const state = started.has(id)
          ? "started"
          : after.ok && waits.length > 0
            ? `waits on ${after.value.titles(waits)}`
            : `queued: ${WAVE_CAP} children already run`;
        const model = child.model === undefined ? undefined : record?.runSettings.model;
        const runsWith = model === undefined ? "" : ` (${model.provider}/${model.id})`;
        return `- ${id} "${child.title}"${runsWith}: ${state}`;
      });
      return {
        ...toolText(
          [
            `Added ${children.length} ${children.length === 1 ? "child" : "children"}:`,
            ...lines,
            "Each reports back with `report` when it is done or needs you. End your turn to wait.",
          ].join("\n"),
        ),
        afterCommit: async () => scheduler.kick(editor.treeId),
      };
    },
  });
}
