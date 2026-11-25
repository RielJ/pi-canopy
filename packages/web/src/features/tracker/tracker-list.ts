import type { TaskKind, TaskRow, TaskState } from "@pi-canopy/shared/tasks/task";
import { matchesTaskQuery } from "@pi-canopy/shared/tasks/task-graph";
import { z } from "zod";

/**
 * The Tracker's state chips (tracker spec FR-R4). `open` is the default and never appears in the
 * URL; `done` lists Done and Dropped tasks.
 */
export const TRACKER_CHIPS = ["open", "ready", "taken", "waiting", "done"] as const;
export type TrackerChip = (typeof TRACKER_CHIPS)[number];

/** The chip a row's derived state counts toward, besides `open` for the three open states. */
const CHIP_OF_STATE = {
  ready: "ready",
  taken: "taken",
  waiting: "waiting",
  done: "done",
  dropped: "done",
} as const satisfies Record<TaskState, Exclude<TrackerChip, "open">>;

export function rowInChip(row: Pick<TaskRow, "state">, chip: TrackerChip): boolean {
  const own = CHIP_OF_STATE[row.state];
  return chip === "open" ? own !== "done" : own === chip;
}

/** A hand-typed `?tag=sync` means a list of one. */
const oneOrMany = <T extends z.ZodType>(item: T) =>
  z.preprocess((value) => (typeof value === "string" ? [value] : value), z.array(item));

/**
 * `/p/$projectId/tracker`'s search params (FR-R3–R5, R8): the query, the state chip (absent for All
 * open), the tag filter and the open task sheet. A bad value drops that one param.
 */
export const TrackerSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  state: z.enum(["ready", "taken", "waiting", "done"]).optional().catch(undefined),
  tag: oneOrMany(z.string().min(1)).optional().catch(undefined),
  task: z.string().min(1).optional().catch(undefined),
});
export type TrackerSearch = z.infer<typeof TrackerSearchSchema>;

export function validateTrackerSearch(search: Record<string, unknown>): TrackerSearch {
  const { q, state, tag, task } = TrackerSearchSchema.parse(search);
  // Every key, even when undefined: the router spreads this over the raw params.
  return { q, state, tag, task };
}

export interface TrackerFilter {
  readonly chip: TrackerChip;
  readonly tags: readonly string[];
  readonly q: string;
}

function hasTags(row: Pick<TaskRow, "tags">, tags: readonly string[]): boolean {
  return tags.every((tag) => row.tags.includes(tag));
}

/** Rows that match every filter: the state chip, every selected tag and the search. */
export function filterTrackerRows(rows: readonly TaskRow[], filter: TrackerFilter): TaskRow[] {
  return rows.filter(
    (row) =>
      rowInChip(row, filter.chip) && hasTags(row, filter.tags) && matchesTaskQuery(row, filter.q),
  );
}

/** Each state chip's count over the rows that match the search and tags (FR-R4). */
export function chipCounts(
  rows: readonly TaskRow[],
  filter: Omit<TrackerFilter, "chip">,
): Record<TrackerChip, number> {
  const counts: Record<TrackerChip, number> = { open: 0, ready: 0, taken: 0, waiting: 0, done: 0 };
  for (const row of rows) {
    if (!hasTags(row, filter.tags) || !matchesTaskQuery(row, filter.q)) continue;
    const own = CHIP_OF_STATE[row.state];
    counts[own] += 1;
    if (own !== "done") counts.open += 1;
  }
  return counts;
}

/**
 * Tag chips (FR-R5): each tag on a row in the chip and search, with its count, most used first,
 * then by name. Selected tags stay listed even at zero so they can be turned off.
 */
export function tagCounts(
  rows: readonly TaskRow[],
  filter: TrackerFilter,
): { tag: string; count: number }[] {
  const counts = new Map<string, number>(filter.tags.map((tag) => [tag, 0]));
  for (const row of rows) {
    if (!rowInChip(row, filter.chip) || !matchesTaskQuery(row, filter.q)) continue;
    for (const tag of row.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export const KIND_ORDER = ["bug", "question", "feature"] as const satisfies readonly TaskKind[];

export const KIND_GROUP_LABEL = {
  bug: "Bugs",
  question: "Questions",
  feature: "Features",
} as const satisfies Record<TaskKind, string>;

const KIND_NOUN = {
  bug: ["bug", "bugs"],
  question: ["question", "questions"],
  feature: ["feature", "features"],
} as const satisfies Record<TaskKind, readonly [string, string]>;

/** Within a group: most unblocked first, then newest (FR-R6). */
function compareRows(a: TaskRow, b: TaskRow): number {
  return b.unblocks - a.unblocks || b.createdAt - a.createdAt;
}

/** FR-R6: rows grouped by kind in the order Bugs, Questions, Features; empty groups left out. */
export function groupTrackerRows(
  rows: readonly TaskRow[],
): { kind: TaskKind; label: string; rows: TaskRow[] }[] {
  return KIND_ORDER.map((kind) => ({
    kind,
    label: KIND_GROUP_LABEL[kind],
    rows: rows.filter((row) => row.kind === kind).sort(compareRows),
  })).filter((group) => group.rows.length > 0);
}

/** FR-R2: open tasks per kind, for example "2 bugs · 1 question · 1 feature". Zero kinds drop out. */
export function kindSummary(rows: readonly TaskRow[]): string {
  return KIND_ORDER.map((kind) => {
    const n = rows.filter((row) => row.kind === kind && rowInChip(row, "open")).length;
    const [one, many] = KIND_NOUN[kind];
    return n === 0 ? null : `${n} ${n === 1 ? one : many}`;
  })
    .filter((part) => part !== null)
    .join(" · ");
}
