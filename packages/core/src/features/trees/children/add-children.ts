/** Children a lead adds below itself: the check of the whole list, and the writes. */
import { randomUUID } from "node:crypto";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ChildTasks } from "@/features/tasks/child-tasks";
import { nodeByRef, nodeLabel } from "../messages/node-texts";
import type { RunSettings } from "../records/run-settings";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { ThreadRole } from "../roles/roles";
import type { ProposedChild } from "./child-args";
import { isAwaited } from "./child-state";
import { placeByLinks } from "./place-by-links";
import type { ChildScheduler } from "./scheduler";
import { type Found, readSubtree, type Subtree } from "./subtree";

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

/** One of the editor's children, by title or number. */
const childByRef = (mine: readonly ThreadRecord[], ref: string): ThreadRecord | undefined =>
  mine.find((node) => node.title === ref) ?? nodeByRef(mine, ref);

type CheckedChildren = {
  readonly tree: Subtree;
  /** The editor's children so far. */
  readonly mine: readonly ThreadRecord[];
  /** Indexes, each after the ones it depends on. */
  readonly order: readonly number[];
};

/** Whether the editor can add these children now. Writes nothing. */
export function checkChildren({
  records,
  editorId,
  children,
}: {
  readonly records: ThreadRecords;
  readonly editorId: ThreadId;
  readonly children: readonly ProposedChild[];
}): Found<CheckedChildren> {
  const tree = readSubtree({ records, editorId });
  if (!tree.ok) return tree;
  const refuse = (error: string) => ({ ok: false, error }) as const;
  const { editor, members } = tree.value;
  const mine = members.filter((node) => node.parentId === editor.id);
  const titles = new Set(mine.map((node) => node.title));
  const taken = children.filter((child) => titles.has(child.title));
  if (taken.length > 0) {
    return refuse(
      `You already have children titled ${taken.map(({ title }) => `"${title}"`).join(", ")}. ` +
        "Pick new titles, or use update_node on the existing ones.",
    );
  }
  for (const [index, child] of children.entries()) {
    if (child.dependsOn?.includes(index) === true) {
      return refuse(`"${child.title}" cannot wait on itself.`);
    }
    const outside = child.dependsOn?.find((dep) => dep >= children.length);
    if (outside !== undefined) {
      return refuse(`"${child.title}": this call has no child at index ${outside}.`);
    }
    const unknown = [...(child.dependsOnTitles ?? []), ...(child.buildsOn ?? [])].find(
      (ref) => childByRef(mine, ref) === undefined,
    );
    if (unknown !== undefined) {
      return refuse(`"${child.title}": none of your earlier children is "${unknown}".`);
    }
  }
  const order = creationOrder(children);
  return order.ok ? { ok: true, value: { tree: tree.value, mine, order: order.value } } : order;
}

/**
 * Asks where the children that name no other child belong, once the editor has children. Only for
 * the model's own call: the user can take a link off in the split card.
 */
export function askPlace(
  mine: readonly ThreadRecord[],
  children: readonly ProposedChild[],
): string | undefined {
  if (!mine.some((node) => isAwaited(node) && node.lifecycle !== "dropped")) return undefined;
  const loose = children.filter(
    ({ dependsOn = [], dependsOnTitles = [], buildsOn }) =>
      buildsOn === undefined && dependsOn.length + dependsOnTitles.length === 0,
  );
  if (loose.length === 0) return undefined;
  const isOne = loose.length === 1;
  return (
    `You already have children, so say where ${loose.map(({ title }) => `"${title}"`).join(", ")} ` +
    `${isOne ? "belongs" : "belong"}: \`buildsOn\` with the earlier children ` +
    `${isOne ? "it continues" : "each continues"}, or [] when it is new work.`
  );
}

/** Asks for what must be true at the end of each build child that came without it. */
export function doneWhenWarning(children: readonly ProposedChild[]): string | undefined {
  const without = children.filter(
    ({ mode, doneWhen = [] }) => mode === "build" && doneWhen.length === 0,
  );
  if (without.length === 0) return undefined;
  return (
    `Without \`doneWhen\`: ${without.map(({ title }) => `"${title}"`).join(", ")}. Once added, ` +
    "give each a short list of what must be true at the end with `update_node`."
  );
}

/**
 * Writes the children and starts the ready ones. Runs inside a batch; kick the tree once it
 * committed. The value says, per child, whether it started and what it waits for.
 */
export function addChildren({
  records,
  scheduler,
  tasks,
  editorId,
  children,
  runSettings,
}: {
  readonly records: ThreadRecords;
  readonly scheduler: Pick<ChildScheduler, "startReady">;
  readonly tasks: Pick<ChildTasks, "take">;
  readonly editorId: ThreadId;
  readonly children: readonly ProposedChild[];
  /** One entry per child, in order. */
  readonly runSettings: readonly RunSettings[];
}): Found<string> {
  const checked = checkChildren({ records, editorId, children });
  if (!checked.ok) return checked;
  const { tree, mine, order } = checked.value;
  const { editor, members } = tree;

  const ids: ThreadId[] = children.map(() => randomUUID());
  const idAt = (index: number): ThreadId[] => ids.slice(index, index + 1);
  const notLinked = new Map<ThreadId, string>();
  let next = members.reduce((max, node) => Math.max(max, node.order + 1), 0);
  for (const index of order) {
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
      doneWhen: child.doneWhen ?? [],
      order: next,
      owns: child.owns ?? [],
      runSettings: runSettings[index] ?? {},
      ...placeByLinks({
        siblings: records
          .listThreads({ treeId: editor.treeId, archived: true })
          .filter((node) => node.parentId === editor.id),
        waits: [
          ...(child.dependsOnTitles ?? []).flatMap((ref) => childByRef(mine, ref)?.id ?? []),
          ...(child.dependsOn ?? []).flatMap(idAt),
        ],
        continues: (child.buildsOn ?? []).flatMap((ref) => childByRef(mine, ref)?.id ?? []),
      }),
    });
    const problem = child.task === undefined ? undefined : tasks.take(id, child.task);
    if (problem !== undefined) notLinked.set(id, problem);
    next += 1;
  }
  const started = new Set(scheduler.startReady(editor.treeId));

  const after = readSubtree({ records, editorId });
  const lines = children.map((child, index) => {
    const id = ids[index] ?? "?";
    const record = records.getThread(id);
    const waits = after.ok && record !== undefined ? after.value.links(record).waitsOn : [];
    const state = started.has(id)
      ? "started"
      : after.ok && waits.length > 0
        ? `waits on ${after.value.titles(waits)}`
        : "queued: the project's build limit is reached";
    const model = child.model === undefined ? undefined : record?.runSettings.model;
    const runsWith = model === undefined ? "" : ` (${model.provider}/${model.id})`;
    const problem = notLinked.get(id);
    const task = problem === undefined ? "" : `. Its task is not linked: ${problem}`;
    return `- ${record === undefined ? id : nodeLabel(record)}${runsWith}: ${state}${task}`;
  });
  return {
    ok: true,
    value: [
      `Added ${children.length} ${children.length === 1 ? "child" : "children"}:`,
      ...lines,
      "Each reports back with `report` when it is done or needs you. End your turn to wait.",
    ].join("\n"),
  };
}
