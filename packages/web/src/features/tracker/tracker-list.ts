import { KIND_LABELS } from "@/features/tasks/task-kind";
import {
  TASK_KINDS,
  TASK_PRIORITIES,
  type TaskKind,
  type TaskPriority,
  type TaskRow,
  type TaskState,
} from "@pi-canopy/shared/contract/tasks/task";
import { matchesTaskQuery } from "@pi-canopy/shared/contract/tasks/task-graph";
import { z } from "zod";

/** Seeds page spec SP-1: Open holds the three open states, Closed holds done and dropped. */
export const TRACKER_STATUSES = ["open", "closed"] as const;
export type TrackerStatus = (typeof TRACKER_STATUSES)[number];

/** SP-2: the State dropdown's options, shown only while Open is selected. */
export const OPEN_STATES = ["ready", "taken", "waiting"] as const;
export type OpenState = (typeof OPEN_STATES)[number];

/** SP-2: the Priority dropdown's options; `none` matches a seed with no priority. */
export const PRIORITY_FILTERS = [...TASK_PRIORITIES, "none"] as const;
export type PriorityFilter = (typeof PRIORITY_FILTERS)[number];

/** SP-2: Filed by is single-select; `anyone` is the default and never in the URL. */
export const FILED_FILTERS = ["anyone", "you", "agents"] as const;
export type FiledFilter = (typeof FILED_FILTERS)[number];

/** SP-4: `newest` is the default and never in the URL. */
export const TRACKER_SORTS = ["newest", "oldest", "updated", "unblocks", "priority"] as const;
export type TrackerSort = (typeof TRACKER_SORTS)[number];

export const STATE_LABELS = {
  ready: "Ready",
  taken: "Taken",
  waiting: "Waiting",
} as const satisfies Record<OpenState, string>;

export const PRIORITY_LABELS = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
} as const satisfies Record<TaskPriority, string>;

export const PRIORITY_FILTER_LABELS = {
  ...PRIORITY_LABELS,
  none: "No priority",
} as const satisfies Record<PriorityFilter, string>;

export const FILED_LABELS = {
  anyone: "Anyone",
  you: "You",
  agents: "Agents",
} as const satisfies Record<FiledFilter, string>;

export const SORT_LABELS = {
  newest: "Newest",
  oldest: "Oldest",
  updated: "Recently updated",
  unblocks: "Most unblocks",
  priority: "Priority",
} as const satisfies Record<TrackerSort, string>;

const OPEN_OF_STATE = {
  ready: true,
  taken: true,
  waiting: true,
  done: false,
  dropped: false,
} as const satisfies Record<TaskState, boolean>;

export function statusOf(row: Pick<TaskRow, "state">): TrackerStatus {
  return OPEN_OF_STATE[row.state] ? "open" : "closed";
}

/** The open state of `state`, or undefined for done and dropped. */
function openStateOf(state: TaskState): OpenState | undefined {
  return state === "done" || state === "dropped" ? undefined : state;
}

/**
 * A repeatable param: a hand-typed `?tag=sync` means a list of one, duplicates collapse, and an
 * empty list counts as absent. One bad item drops the whole param (SP-7).
 */
const repeatable = <T extends z.ZodType<string>>(item: T) =>
  z
    .preprocess((value) => (typeof value === "string" ? [value] : value), z.array(item))
    .transform((list) => {
      const unique = [...new Set(list)];
      return unique.length === 0 ? undefined : unique;
    })
    .optional()
    .catch(undefined);

/**
 * `/p/$projectId/tracker`'s raw search params (SP-7, spec §5). Each key parses on its own, so a bad
 * value drops only that key. `state` also takes the legacy `done` (SP-8).
 */
const RawTrackerSearchSchema = z.object({
  q: z.string().optional().catch(undefined),
  status: z.literal("closed").optional().catch(undefined),
  state: repeatable(z.enum([...OPEN_STATES, "done"])),
  kind: repeatable(z.enum(TASK_KINDS)),
  priority: repeatable(z.enum(PRIORITY_FILTERS)),
  tag: repeatable(z.string().min(1)),
  filed: z.enum(["you", "agents"]).optional().catch(undefined),
  sort: z.enum(["oldest", "updated", "unblocks", "priority"]).optional().catch(undefined),
  task: z.string().min(1).optional().catch(undefined),
});

export interface TrackerSearch {
  readonly q?: string | undefined;
  readonly status?: "closed" | undefined;
  readonly state?: readonly OpenState[] | undefined;
  readonly kind?: readonly TaskKind[] | undefined;
  readonly priority?: readonly PriorityFilter[] | undefined;
  readonly tag?: readonly string[] | undefined;
  readonly filed?: "you" | "agents" | undefined;
  readonly sort?: Exclude<TrackerSort, "newest"> | undefined;
  readonly task?: string | undefined;
}

function isOpenState(state: OpenState | "done"): state is OpenState {
  return state !== "done";
}

/**
 * Parses the URL into a `TrackerSearch`. Legacy `?state=done` opens Closed; `?state=ready` opens
 * Open with Ready selected (SP-8). State filters drop while Closed: the dropdown is hidden there.
 */
export function validateTrackerSearch(search: Record<string, unknown>): TrackerSearch {
  const raw = RawTrackerSearchSchema.parse(search);
  const legacyDone = raw.state?.includes("done") === true;
  const status = raw.status ?? (legacyDone ? "closed" : undefined);
  const openStates = raw.state?.filter(isOpenState) ?? [];
  const state = status === "closed" || openStates.length === 0 ? undefined : openStates;
  // Every key, even when undefined: the router spreads this over the raw params.
  return {
    q: raw.q,
    status,
    state,
    kind: raw.kind,
    priority: raw.priority,
    tag: raw.tag,
    filed: raw.filed,
    sort: raw.sort,
    task: raw.task,
  };
}

/** Drops empty and default values, so the URL carries only what is set (SP-7). */
export function compactTrackerSearch(search: TrackerSearch): TrackerSearch {
  const q = search.q?.trim() === "" ? undefined : search.q;
  const list = <T>(value: readonly T[] | undefined) =>
    value === undefined || value.length === 0 ? undefined : value;
  const state = search.status === "closed" ? undefined : list(search.state);
  const entries = {
    q,
    status: search.status,
    state,
    kind: list(search.kind),
    priority: list(search.priority),
    tag: list(search.tag),
    filed: search.filed,
    sort: search.sort,
    task: search.task,
  };
  return Object.fromEntries(
    Object.entries(entries).filter(([, value]) => value !== undefined),
  ) satisfies TrackerSearch;
}

/** The filters a search selects, with defaults filled in. */
export interface TrackerFilter {
  readonly status: TrackerStatus;
  readonly states: readonly OpenState[];
  readonly kinds: readonly TaskKind[];
  readonly priorities: readonly PriorityFilter[];
  readonly tags: readonly string[];
  readonly filed: FiledFilter;
  readonly q: string;
}

export function trackerFilter(search: TrackerSearch): TrackerFilter {
  return {
    status: search.status ?? "open",
    states: search.status === "closed" ? [] : (search.state ?? []),
    kinds: search.kind ?? [],
    priorities: search.priority ?? [],
    tags: search.tag ?? [],
    filed: search.filed ?? "anyone",
    q: search.q ?? "",
  };
}

type Facet = "status" | "states" | "kinds" | "priorities" | "tags";

/** OR within one list (SP-3); an empty list matches everything. */
function anyOf<T>(selected: readonly T[], value: T): boolean {
  return selected.length === 0 || selected.includes(value);
}

function matchesFiled(row: Pick<TaskRow, "filedBy">, filed: FiledFilter): boolean {
  if (filed === "anyone") return true;
  return filed === "you" ? row.filedBy.kind === "user" : row.filedBy.kind === "thread";
}

/** Whether `row` passes every filter except the facets in `skip` (AND across dropdowns, SP-3). */
function matches(row: TaskRow, filter: TrackerFilter, skip: readonly Facet[] = []): boolean {
  if (!skip.includes("status") && statusOf(row) !== filter.status) return false;
  const open = openStateOf(row.state);
  if (!skip.includes("states") && open !== undefined && !anyOf(filter.states, open)) return false;
  if (!skip.includes("kinds") && !anyOf(filter.kinds, row.kind)) return false;
  if (!skip.includes("priorities") && !anyOf(filter.priorities, row.priority ?? "none"))
    return false;
  // Tags combine with AND: a seed must carry every selected tag (FR-R5).
  if (!skip.includes("tags") && !filter.tags.every((tag) => row.tags.includes(tag))) return false;
  return matchesFiled(row, filter.filed) && matchesTaskQuery(row, filter.q);
}

export function filterTrackerRows(rows: readonly TaskRow[], filter: TrackerFilter): TaskRow[] {
  return rows.filter((row) => matches(row, filter));
}

/** SP-1: Open and Closed counts under every other filter. Closed ignores State, as its dropdown. */
export function statusCounts(
  rows: readonly TaskRow[],
  filter: TrackerFilter,
): Record<TrackerStatus, number> {
  const counts: Record<TrackerStatus, number> = { open: 0, closed: 0 };
  for (const row of rows) if (matches(row, filter, ["status"])) counts[statusOf(row)] += 1;
  return counts;
}

export interface FacetCounts {
  readonly states: Record<OpenState, number>;
  readonly kinds: Record<TaskKind, number>;
  readonly priorities: Record<PriorityFilter, number>;
  /** Most used first, then by name. Selected tags stay listed at zero so they can be turned off. */
  readonly tags: readonly { tag: string; count: number }[];
}

/** Each dropdown option's count under every other filter, ignoring that dropdown's own choice. */
export function facetCounts(rows: readonly TaskRow[], filter: TrackerFilter): FacetCounts {
  const states: Record<OpenState, number> = { ready: 0, taken: 0, waiting: 0 };
  const kinds: Record<TaskKind, number> = { bug: 0, question: 0, feature: 0 };
  const priorities: Record<PriorityFilter, number> = {
    urgent: 0,
    high: 0,
    medium: 0,
    low: 0,
    none: 0,
  };
  const tags = new Map<string, number>(filter.tags.map((tag) => [tag, 0]));
  for (const row of rows) {
    const open = openStateOf(row.state);
    if (open !== undefined && matches(row, filter, ["states"])) states[open] += 1;
    if (matches(row, filter, ["kinds"])) kinds[row.kind] += 1;
    if (matches(row, filter, ["priorities"])) priorities[row.priority ?? "none"] += 1;
    if (matches(row, filter, ["tags"]))
      for (const tag of row.tags) tags.set(tag, (tags.get(tag) ?? 0) + 1);
  }
  return {
    states,
    kinds,
    priorities,
    tags: [...tags]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
  };
}

/** SP-5: Urgent first, unset last. */
const PRIORITY_RANK = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
} as const satisfies Record<PriorityFilter, number>;

const SORT_KEY = {
  newest: () => 0,
  oldest: (a, b) => a.createdAt - b.createdAt,
  updated: (a, b) => b.updatedAt - a.updatedAt,
  unblocks: (a, b) => b.unblocks - a.unblocks,
  priority: (a, b) => PRIORITY_RANK[a.priority ?? "none"] - PRIORITY_RANK[b.priority ?? "none"],
} as const satisfies Record<TrackerSort, (a: TaskRow, b: TaskRow) => number>;

/** SP-4: the chosen sort, ties broken by newest `createdAt`, then by `id`. */
export function sortTrackerRows(rows: readonly TaskRow[], sort: TrackerSort): TaskRow[] {
  const key = SORT_KEY[sort];
  return rows.toSorted(
    (a, b) => key(a, b) || b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export interface TrackerToken {
  /** Stable React key, e.g. `kind:bug`. */
  readonly id: string;
  readonly label: string;
  /** The search with this token removed. */
  readonly search: TrackerSearch;
}

function without<T>(list: readonly T[] | undefined, value: T): T[] {
  return (list ?? []).filter((item) => item !== value);
}

/** SP-6: one removable token per active filter. The default view yields none. */
export function trackerTokens(search: TrackerSearch): TrackerToken[] {
  const filter = trackerFilter(search);
  return [
    ...filter.states.map((state) => ({
      id: `state:${state}`,
      label: `State: ${STATE_LABELS[state]}`,
      search: { ...search, state: without(search.state, state) },
    })),
    ...filter.kinds.map((kind) => ({
      id: `kind:${kind}`,
      label: `Kind: ${KIND_LABELS[kind]}`,
      search: { ...search, kind: without(search.kind, kind) },
    })),
    ...filter.priorities.map((priority) => ({
      id: `priority:${priority}`,
      label: `Priority: ${PRIORITY_FILTER_LABELS[priority]}`,
      search: { ...search, priority: without(search.priority, priority) },
    })),
    ...filter.tags.map((tag) => ({
      id: `tag:${tag}`,
      label: `#${tag}`,
      search: { ...search, tag: without(search.tag, tag) },
    })),
    ...(filter.filed === "anyone"
      ? []
      : [
          {
            id: `filed:${filter.filed}`,
            label: `Filed by: ${FILED_LABELS[filter.filed]}`,
            search: { ...search, filed: undefined },
          },
        ]),
  ];
}

/**
 * Clears every filter and the search. The toolbar keeps Open/Closed and the sort; the empty state
 * (`resetStatus`) goes back to Open too, since Closed alone can hide everything.
 */
export function clearTrackerFilters(
  search: TrackerSearch,
  { resetStatus = false }: { resetStatus?: boolean } = {},
): TrackerSearch {
  return {
    task: search.task,
    sort: search.sort,
    ...(resetStatus ? {} : { status: search.status }),
  };
}

/** Whether anything besides the sort narrows the list (Closed counts: it hides open seeds). */
export function isFiltered(search: TrackerSearch): boolean {
  return trackerTokens(search).length > 0 || (search.q ?? "").trim() !== "" || !!search.status;
}

/** SP-23: the selection keeps only seeds still in view. Returns `selected` itself when unchanged. */
export function pruneSelection(
  selected: ReadonlySet<string>,
  visible: readonly Pick<TaskRow, "id">[],
): ReadonlySet<string> {
  if (selected.size === 0) return selected;
  const ids = new Set(visible.map((row) => row.id));
  const kept = [...selected].filter((id) => ids.has(id));
  return kept.length === selected.size ? selected : new Set(kept);
}

export const KIND_ORDER = ["bug", "question", "feature"] as const satisfies readonly TaskKind[];

const KIND_NOUN = {
  bug: ["bug", "bugs"],
  question: ["question", "questions"],
  feature: ["feature", "features"],
} as const satisfies Record<TaskKind, readonly [string, string]>;

/** FR-R2: open tasks per kind, for example "2 bugs · 1 question · 1 feature". Zero kinds drop out. */
export function kindSummary(rows: readonly TaskRow[]): string {
  return KIND_ORDER.map((kind) => {
    const n = rows.filter((row) => row.kind === kind && statusOf(row) === "open").length;
    const [one, many] = KIND_NOUN[kind];
    return n === 0 ? null : `${n} ${n === 1 ? one : many}`;
  })
    .filter((part) => part !== null)
    .join(" · ");
}
