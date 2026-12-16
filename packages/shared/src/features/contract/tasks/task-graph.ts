import { MAX_TASK_SLUG_LENGTH, type Task, type TaskRow, type TaskState } from "./task";

/**
 * Pure rules over one project's tasks (tracker spec FR-T2, FR-T6, FR-T7, FR-A1, FR-A2). The server
 * store and the web mock API both use these, so the two cannot disagree.
 */

type StateInput = Pick<Task, "closed" | "takenBy" | "blockedBy">;

/**
 * FR-T2, checked in order: closed, then any blocker not Done (a Dropped blocker still blocks; the
 * user removes the link), then taken, else ready. A blocker id with no task is ignored: Delete
 * refuses a referenced task, so a missing one is a leftover, not a reason to wait forever.
 */
export function deriveTaskState(
  task: StateInput,
  closedOf: (id: string) => Task["closed"] | undefined,
): TaskState {
  if (task.closed !== null) return task.closed;
  const blocked = task.blockedBy.some((id) => {
    const closed = closedOf(id);
    return closed !== undefined && closed !== "done";
  });
  if (blocked) return "waiting";
  return task.takenBy === null ? "ready" : "taken";
}

/** FR-T7: open tasks whose `blockedBy` lists `taskId`, directly. */
export function unblocksCount(taskId: string, tasks: readonly Task[]): number {
  return tasks.filter((t) => t.closed === null && t.blockedBy.includes(taskId)).length;
}

/** Every task as a row, in input order, with its derived state and unblocks count. */
export function toTaskRows(tasks: readonly Task[]): TaskRow[] {
  const closed = new Map(tasks.map((t) => [t.id, t.closed]));
  return tasks.map((task) => ({
    ...task,
    state: deriveTaskState(task, (id) => (closed.has(id) ? (closed.get(id) ?? null) : undefined)),
    unblocks: unblocksCount(task.id, tasks),
  }));
}

/**
 * FR-T6: would making `taskId` wait on `blockerId` close a cycle? Returns the cycle as task ids,
 * starting and ending at `taskId` (`[a, b, a]` for a direct one), or null when the link is safe.
 */
export function findBlockerCycle(
  tasks: readonly Pick<Task, "id" | "blockedBy">[],
  taskId: string,
  blockerId: string,
): string[] | null {
  if (taskId === blockerId) return [taskId, taskId];
  const blockedBy = new Map(tasks.map((t) => [t.id, t.blockedBy]));
  const seen = new Set<string>();
  const walk = (id: string, path: string[]): string[] | null => {
    if (id === taskId) return path;
    if (seen.has(id)) return null;
    seen.add(id);
    for (const next of blockedBy.get(id) ?? []) {
      const found = walk(next, [...path, next]);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(blockerId, [taskId, blockerId]);
}

const SLUG_BODY_MAX = MAX_TASK_SLUG_LENGTH - 4; // room for "-999"

/**
 * A kebab-case slug from a title, unique against `taken` (FR-T1): accents dropped, every run of
 * other characters becomes one `-`, cut at a word boundary, then `-2`, `-3`, … on a collision.
 */
export function slugifyTaskTitle(title: string, taken: ReadonlySet<string>): string {
  const words = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0);
  let base = "";
  for (const word of words) {
    const next = base === "" ? word : `${base}-${word}`;
    if (next.length > SLUG_BODY_MAX) break;
    base = next;
  }
  if (base === "") base = words[0]?.slice(0, SLUG_BODY_MAX) ?? "task";
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** FR-R3, FR-A1: case-insensitive substring match on title, slug, tags and body. */
export function matchesTaskQuery(
  task: Pick<Task, "title" | "slug" | "tags" | "body">,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return (
    task.title.toLowerCase().includes(q) ||
    task.slug.includes(q) ||
    task.tags.some((tag) => tag.includes(q)) ||
    task.body.toLowerCase().includes(q)
  );
}

/** Words that carry no meaning for duplicate matching. */
const STOP_WORDS = new Set(
  "a an the of to in on for is are be and or with without when while it its this that as at by from not no does do doesnt dont isnt".split(
    " ",
  ),
);

/** Lowercase meaningful words of a title, with a plural `s` dropped from words over 3 letters. */
function titleWords(title: string): Set<string> {
  const words = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
  return new Set(words);
}

/** Jaccard similarity of two titles' meaningful words, 0 to 1. Two empty titles score 0. */
export function titleSimilarity(a: string, b: string): number {
  const wa = titleWords(a);
  const wb = titleWords(b);
  if (wa.size === 0 || wb.size === 0) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared += 1;
  return shared / (wa.size + wb.size - shared);
}

/** FR-A2: a title at or above this similarity to an open task is a duplicate. */
export const DUPLICATE_TITLE_THRESHOLD = 0.6;
export const MAX_DUPLICATE_MATCHES = 5;

/** FR-A2: open tasks whose title is a near-duplicate of `title`, closest first, at most 5. */
export function findDuplicateTasks<T extends Pick<Task, "title" | "closed">>(
  title: string,
  tasks: readonly T[],
): T[] {
  return tasks
    .filter((t) => t.closed === null)
    .map((task) => ({ task, score: titleSimilarity(title, task.title) }))
    .filter((m) => m.score >= DUPLICATE_TITLE_THRESHOLD)
    .sort((x, y) => y.score - x.score)
    .slice(0, MAX_DUPLICATE_MATCHES)
    .map((m) => m.task);
}
