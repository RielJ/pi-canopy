import type { TaskKind, TaskRow, TaskState } from "@pi-canopy/shared/contract/tasks/task";
import { matchesTaskQuery } from "@pi-canopy/shared/contract/tasks/task-graph";

/**
 * The Tracker's list filters (tracker spec FR-R2–R4). `GET /projects/:id/tasks` returns every row,
 * so the client filters: by derived state, by kind, and by the `q` search over title, slug, tags
 * and body. An omitted filter matches every row.
 */
export interface TaskFilter {
  readonly states?: ReadonlySet<TaskState>;
  readonly kinds?: ReadonlySet<TaskKind>;
  readonly q?: string;
}

export function filterTaskRows(rows: readonly TaskRow[], filter: TaskFilter): TaskRow[] {
  const { states, kinds, q = "" } = filter;
  return rows.filter(
    (row) =>
      (states === undefined || states.has(row.state)) &&
      (kinds === undefined || kinds.has(row.kind)) &&
      matchesTaskQuery(row, q),
  );
}
