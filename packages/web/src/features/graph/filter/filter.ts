import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import type { ThreadMode, ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import { assertNever } from "@pi-canopy/shared/threads/thread-status";
import { isNodeRef } from "@/features/threads/node-tag";

/**
 * W8 status groups, in the order the filter shows them. `idle` (active, nothing running, nothing
 * asked) is not in the spec's list; without it an idle thread could never match a status filter.
 */
export const STATUS_GROUPS = [
  "needs_you",
  "running",
  "queued",
  "waiting",
  "ready",
  "idle",
  "done",
  "dropped",
  "archived",
  "failed",
] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];

export const STATUS_GROUP_LABEL: Record<StatusGroup, string> = {
  needs_you: "Your turn",
  running: "Running",
  queued: "Queued",
  waiting: "Waiting",
  ready: "Ready",
  idle: "Idle",
  done: "Done",
  dropped: "Dropped",
  archived: "Archived",
  failed: "Failed",
};

export const THREAD_MODES = ["discuss", "build"] as const satisfies readonly ThreadMode[];

export const MODE_LABEL: Record<ThreadMode, string> = { discuss: "Discuss", build: "Build" };

export function statusGroup(status: ThreadStatus): StatusGroup {
  switch (status.kind) {
    case "needs_you":
      return "needs_you";
    case "discussing":
    case "splitting":
    case "building":
    case "completing":
    case "checking":
      return "running";
    case "queued":
    case "checks_queued":
      return "queued";
    // For `blocked` its parent acts, not the user.
    case "waiting":
    case "waiting_on_node":
    case "waiting_on_parent":
    case "waiting_on_command":
    case "waiting_on_sibling":
    case "behind_dep":
    case "blocked":
      return "waiting";
    case "ready":
      return "ready";
    case "idle":
      return "idle";
    // A merged feature is finished; the Done filter finds its HEAD.
    case "done":
    case "merged":
      return "done";
    case "dropped":
      return "dropped";
    case "archived":
      return "archived";
    case "failed":
      return "failed";
    default:
      return assertNever(status);
  }
}

/** The thread filter as it lives in the URL (W8). Every field is optional; empty means "any". */
export type ThreadFilter = {
  readonly q?: string;
  readonly status?: readonly StatusGroup[];
  readonly mode?: readonly ThreadMode[];
  readonly hideSettled?: boolean;
  /** Tags (FR-11a); a thread matches when it has any of them. */
  readonly tag?: readonly string[];
  /** Show merged and closed trees on All roots and in the root picker; they are put away by default. */
  readonly showMerged?: boolean;
};

/** What the filter reads from a thread; `tags` is optional on graph nodes. */
export type FilterableThread = Pick<
  TreeNode,
  "title" | "status" | "mode" | "nodeLabel" | "number"
> & {
  readonly tags?: readonly string[];
};

/** Done (merged included), dropped and archived threads: what "Hide settled" removes. */
export function isSettled(status: ThreadStatus): boolean {
  return statusGroup(status) === "done" || status.kind === "dropped" || status.kind === "archived";
}

function searchWords(q: string | undefined): string[] {
  return (q ?? "").trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
}

/** One count per active control, for the filter button's badge; 0 means no filter. */
export function activeFilterCount(filter: ThreadFilter): number {
  return (
    (searchWords(filter.q).length > 0 ? 1 : 0) +
    (filter.status?.length ?? 0) +
    (filter.mode?.length ?? 0) +
    (filter.tag?.length ?? 0) +
    (filter.hideSettled === true ? 1 : 0) +
    (filter.showMerged === true ? 1 : 0)
  );
}

/**
 * Whether a thread matches the filter. The search matches when every word is in the title (any
 * case) or names the node (`3a.4a`, `#14`, `14`). Status groups and modes each match when the list is empty or holds the thread's value;
 * tags match when the list is empty or shares a tag with the thread. With "Hide settled" on, a settled thread never matches: it is on the canvas only as an
 * ancestor that a visible thread needs, so it is dimmed.
 */
export function matchesFilter(node: FilterableThread, filter: ThreadFilter): boolean {
  const words = searchWords(filter.q);
  if (words.length > 0) {
    const title = node.title.toLocaleLowerCase();
    if (!words.every((word) => title.includes(word) || isNodeRef(node, word))) return false;
  }
  if (filter.status !== undefined && filter.status.length > 0) {
    if (!filter.status.includes(statusGroup(node.status))) return false;
  }
  if (filter.mode !== undefined && filter.mode.length > 0) {
    if (!filter.mode.includes(node.mode)) return false;
  }
  if (filter.tag !== undefined && filter.tag.length > 0) {
    const tags = node.tags ?? [];
    if (!filter.tag.some((tag) => tags.includes(tag))) return false;
  }
  if (filter.hideSettled === true && isSettled(node.status)) return false;
  return true;
}

/** An edge matches when both ends do; an end not in the graph yet counts as matching. */
export function edgeMatchesFilter(
  nodes: ReadonlyMap<string, FilterableThread>,
  edge: { readonly source: string; readonly target: string },
  filter: ThreadFilter,
): boolean {
  const from = nodes.get(edge.source);
  const to = nodes.get(edge.target);
  return (
    (from === undefined || matchesFilter(from, filter)) &&
    (to === undefined || matchesFilter(to, filter))
  );
}

/**
 * The threads "Hide settled" keeps: every unsettled thread, plus each ancestor (by `parentId`)
 * that connects one to its root, settled or not. Returns null when "Hide settled" is off, which
 * means every thread stays. This is the only filter that changes topology, so the canvas lays
 * out this set.
 */
export function keptThreadIds(
  nodes: ReadonlyMap<string, Pick<TreeNode, "id" | "parentId" | "status">>,
  filter: ThreadFilter,
): ReadonlySet<string> | null {
  if (filter.hideSettled !== true) return null;
  const kept = new Set<string>();
  for (const node of nodes.values()) {
    if (isSettled(node.status)) continue;
    let current: Pick<TreeNode, "id" | "parentId" | "status"> | undefined = node;
    while (current !== undefined && !kept.has(current.id)) {
      kept.add(current.id);
      current = current.parentId === null ? undefined : nodes.get(current.parentId);
    }
  }
  return kept;
}

/**
 * A stable string for the kept set, so the canvas reruns layout only when it changes (a status
 * change that settles a thread under "Hide settled" is a topology change for the canvas).
 */
export function keptKey(kept: ReadonlySet<string> | null): string {
  return kept === null ? "" : [...kept].toSorted().join("\n");
}

/** Every tag on the threads, each once and sorted: the tag filter's options. */
export function tagOptions(rows: readonly { readonly tags?: readonly string[] }[]): string[] {
  return [...new Set(rows.flatMap((row) => row.tags ?? []))].toSorted((a, b) => a.localeCompare(b));
}
