/** Children a lead adds below itself: the check of the whole list, and the writes. */
import { randomUUID } from "node:crypto";
import type { SplitAgent } from "@pi-canopy/shared/cards/split";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { ChildTasks } from "@/features/tasks/child-tasks";
import { idAndTitle } from "../messages/node-texts";
import type { RunSettings } from "../records/run-settings";
import type { ThreadRecord, ThreadRecords, WaitKinds } from "../records/thread-records";
import type { ThreadRole } from "../roles/roles";
import { type PlannedPlace, placeFields, planPlaces, pushDown } from "./placement";
import { byThreadId, pausedBy } from "./paused";
import type { ChildScheduler } from "./scheduler";
import { type Found, readSubtree, type Subtree } from "./subtree";

const roleOf = (child: SplitAgent): ThreadRole => (child.lead === true ? "lead" : child.mode);

/** The call's children ordered so each comes after the ones it depends on; cycles are refused. */
function creationOrder(children: readonly SplitAgent[]): Found<readonly number[]> {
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

type PlannedChild = {
  readonly child: SplitAgent;
  readonly index: number;
  readonly place: PlannedPlace;
  readonly needs: ThreadRecord["needs"];
  readonly waitKinds: WaitKinds;
};

type CheckedChildren = {
  readonly tree: Subtree;
  /** Each after the ones it waits for. */
  readonly planned: readonly PlannedChild[];
};

/** Whether the editor can add these children now. Writes nothing. */
export function checkChildren({
  records,
  editorId,
  children,
}: {
  readonly records: ThreadRecords;
  readonly editorId: ThreadId;
  readonly children: readonly SplitAgent[];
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
      `You already have children with these titles: ${mine
        .filter((node) => taken.some(({ title }) => title === node.title))
        .map(idAndTitle)
        .join(", ")}. ` + "Pick new titles, or use update_node on the existing ones.",
    );
  }
  const nodeAt = (ref: string): ThreadId | undefined => tree.value.find(ref)?.id;
  const ids: ThreadId[] = children.map(() => randomUUID());
  const idOf = (ref: string): ThreadId | undefined =>
    ids[children.findIndex((child) => child.title === ref)] ?? nodeAt(ref);
  for (const [index, child] of children.entries()) {
    if (child.dependsOn?.includes(index) === true) {
      return refuse(`"${child.title}" cannot wait on itself.`);
    }
    const outside = child.dependsOn?.find((dep) => dep >= children.length);
    if (outside !== undefined) {
      return refuse(`"${child.title}": this call has no child at index ${outside}.`);
    }
    const { dependsOnTitles = [], buildsOn = [], before } = child;
    const named = [...dependsOnTitles, ...buildsOn, ...(before === undefined ? [] : [before])];
    const unknown = named.find((ref) => nodeAt(ref) === undefined);
    if (unknown !== undefined) {
      return refuse(`"${child.title}": no node in this tree is "${unknown}".`);
    }
  }
  const order = creationOrder(children);
  if (!order.ok) return order;

  const ordered = order.value.flatMap((index) => {
    const child = children[index];
    const id = ids[index];
    return child === undefined || id === undefined ? [] : [{ child, index, id }];
  });
  const places = planPlaces({
    members,
    parentId: editor.id,
    nodes: ordered.map(({ child, id }) => {
      const { title, dependsOn = [], dependsOnTitles = [], buildsOn = [] } = child;
      const after = child.after === undefined ? undefined : idOf(child.after);
      const before = child.before === undefined ? undefined : nodeAt(child.before);
      return {
        id,
        title,
        waits: [
          ...dependsOnTitles.flatMap((ref) => nodeAt(ref) ?? []),
          ...dependsOn.flatMap((at) => ids[at] ?? []),
        ],
        handOvers: (child.needs ?? []).flatMap(({ node, until }) =>
          until === undefined ? [] : (idOf(node) ?? []),
        ),
        continues: buildsOn.flatMap((ref) => nodeAt(ref) ?? []),
        ...(child.independent === true ? { after: null } : after === undefined ? {} : { after }),
        ...(before === undefined ? {} : { before }),
      };
    }),
  });
  if (!places.ok) return places;
  const planned = places.value.flatMap((place, at) => {
    const entry = ordered[at];
    if (entry === undefined) return [];
    const needs = Object.fromEntries(
      (entry.child.needs ?? []).flatMap(({ node, need }) => {
        const id = idOf(node);
        return id === undefined ? [] : [[id, need] as const];
      }),
    );
    const waitKinds = Object.fromEntries(
      (entry.child.needs ?? []).flatMap(({ node, until }) => {
        const id = idOf(node);
        return id === undefined || until === undefined ? [] : [[id, "one"] as const];
      }),
    );
    return [{ child: entry.child, index: entry.index, place, needs, waitKinds }];
  });
  return { ok: true, value: { tree: tree.value, planned } };
}

/** Asks for what must be true at the end of each build child that came without it. */
export function doneWhenWarning(children: readonly SplitAgent[]): string | undefined {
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
  readonly children: readonly SplitAgent[];
  /** One entry per child, in order. */
  readonly runSettings: readonly RunSettings[];
}): Found<string> {
  const checked = checkChildren({ records, editorId, children });
  if (!checked.ok) return checked;
  const { tree, planned } = checked.value;
  const { editor, members } = tree;

  const ids = new Map(planned.map(({ index, place }) => [index, place.id]));
  const notLinked = new Map<ThreadId, string>();
  let next = members.reduce((max, node) => Math.max(max, node.order + 1), 0);
  for (const { child, index, place, needs, waitKinds } of planned) {
    const { id } = place;
    records.createThread({
      ...placeFields(place),
      needs,
      waitKinds,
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
    });
    pushDown(records, place);
    const problem = child.task === undefined ? undefined : tasks.take(id, child.task);
    if (problem !== undefined) notLinked.set(id, problem);
    next += 1;
  }
  const started = new Set(scheduler.startReady(editor.treeId));

  const after = readSubtree({ records, editorId });
  const now = byThreadId(after.ok ? after.value.members : []);
  const lines = children.map((child, index) => {
    const id = ids.get(index) ?? "?";
    const record = records.getThread(id);
    const waits = after.ok && record !== undefined ? after.value.links(record).waitsOn : [];
    const paused = record === undefined ? [] : pausedBy(record, now);
    const state = started.has(id)
      ? "started"
      : paused.length > 0
        ? `paused, because what it needs does not come: ${paused.map(idAndTitle).join(", ")}`
        : after.ok && waits.length > 0
          ? `waits on ${after.value.titles(waits)}`
          : "queued: the project's build limit is reached";
    const model = child.model === undefined ? undefined : record?.runSettings.model;
    const runsWith = model === undefined ? "" : ` (${model.provider}/${model.id})`;
    const problem = notLinked.get(id);
    const task = problem === undefined ? "" : `. Its task is not linked: ${problem}`;
    return `- ${record === undefined ? id : idAndTitle(record)}${runsWith}: ${state}${task}`;
  });
  // The wait for the node it comes after has no reason of its own.
  const unsaid = planned.flatMap(({ child, place: { afterId }, needs }) => {
    const above = afterId === null ? undefined : records.getThread(afterId);
    if (above === undefined || needs[above.id] === undefined) return [];
    return [
      `"${child.title}" comes after ${idAndTitle(above)}, so your \`need\` for it is not in its ` +
        "brief. Add it with `update_node` when the brief does not say it.",
    ];
  });
  return {
    ok: true,
    value: [
      `Added ${children.length} ${children.length === 1 ? "child" : "children"}:`,
      ...lines,
      ...unsaid,
      "Each reports back with `report` when it is done or needs you. End your turn to wait.",
    ].join("\n"),
  };
}
