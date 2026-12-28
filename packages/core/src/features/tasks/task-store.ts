/**
 * The task store (tracker spec FR-T1): tasks and the replay of their writes in `canopy.sqlite`
 * (`tasks` and `task_replays`, migration 14). The one module that reads and writes those tables.
 * Every read is synchronous, so a caller always sees the last write. `subscribe` hears the
 * project whose tasks changed, once the outermost write has committed.
 */
import type { Task, TaskRow } from "@pi-canopy/shared/tasks/task";
import { TaskIdSchema, TaskSchema } from "@pi-canopy/shared/tasks/task";
import { toTaskRows } from "@pi-canopy/shared/tasks/task-graph";
import { z } from "zod";
import type { Store } from "@/features/store/store";

/** The result a replayed write returns: the task as it is now, or how the task went away. */
export const TaskReplaySchema = z.object({
  requestId: z.string().min(1),
  taskId: TaskIdSchema,
  outcome: z.enum(["task", "deleted", "dropped"]),
});
export type TaskReplay = z.infer<typeof TaskReplaySchema>;

/** The most write `requestId`s the store remembers; the oldest go first. */
export const MAX_TASK_REPLAYS = 500;

/** The write surface of one store transaction. Every task change goes through it. */
export type TaskWriter = {
  /** The stored task, as this transaction sees it. */
  current(id: string): Task | undefined;
  /** Writes `task`; a new one joins the end of its project's list. */
  put(task: Task): void;
  /** Removes `task` from its project's list. */
  remove(task: Task): void;
  /** Records what a write with `replay.requestId` returned. */
  remember(replay: TaskReplay): void;
};

export type TaskStore = {
  get(id: string): Task | undefined;
  /** The tasks of `projectId`, in creation order. */
  list(projectId: string): readonly Task[];
  /** The tasks of `projectId` as rows, with derived state and unblocks, in creation order. */
  rows(projectId: string): TaskRow[];
  /** One task as a row, derived against its project. */
  row(id: string): TaskRow | undefined;
  /** What an earlier write with `requestId` returned, if the store still remembers it. */
  replay(requestId: string): TaskReplay | undefined;
  /** The open task `threadId` works on, else the last one it finished, if any. */
  takenBy(threadId: string): Task | undefined;
  /** Every task `threadId` has taken and not given back, open or closed. */
  allTakenBy(threadId: string): readonly Task[];
  /**
   * One transaction: a read-check-write never interleaves with another. A call inside a store
   * transaction of someone else (a thread's creating commit) joins it. A throw rolls back.
   */
  write<R>(run: (writer: TaskWriter) => R): R;
  /** Hears the project id of every changed task. Returns the unsubscribe. */
  subscribe(listener: (projectId: string) => void): () => void;
};

function parseTask(row: Record<string, unknown>): Task {
  const data = row["data"];
  if (typeof data !== "string") throw new Error("a task row has no data");
  return TaskSchema.parse(JSON.parse(data));
}

export function createTaskStore({ store }: { store: Store }): TaskStore {
  const { db } = store;
  const listeners = new Set<(projectId: string) => void>();
  const changed = new Set<string>();
  let depth = 0;

  function flush(): void {
    const projects = [...changed];
    changed.clear();
    for (const projectId of projects) for (const listener of listeners) listener(projectId);
  }

  const get = (id: string): Task | undefined => {
    const row = db.prepare("SELECT data FROM tasks WHERE id = ?").get(id);
    return row === undefined ? undefined : parseTask(row);
  };

  const list = (projectId: string): Task[] =>
    db
      .prepare("SELECT data FROM tasks WHERE project_id = ? ORDER BY seq")
      .all(projectId)
      .map(parseTask);

  const writer: TaskWriter = {
    current: get,
    put(task) {
      const data = JSON.stringify(TaskSchema.parse(task));
      db.prepare(
        `INSERT INTO tasks (id, project_id, slug, taken_by, data) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET slug = excluded.slug, taken_by = excluded.taken_by,
           data = excluded.data`,
      ).run(task.id, task.projectId, task.slug, task.takenBy, data);
      changed.add(task.projectId);
    },
    remove(task) {
      db.prepare("DELETE FROM tasks WHERE id = ?").run(task.id);
      changed.add(task.projectId);
    },
    remember(replay) {
      db.prepare(
        `INSERT INTO task_replays (request_id, task_id, outcome) VALUES (?, ?, ?)
         ON CONFLICT (request_id) DO NOTHING`,
      ).run(replay.requestId, replay.taskId, replay.outcome);
      db.prepare(
        "DELETE FROM task_replays WHERE seq <= (SELECT MAX(seq) FROM task_replays) - ?",
      ).run(MAX_TASK_REPLAYS);
    },
  };

  return {
    get,
    list,
    rows: (projectId) => toTaskRows(list(projectId)),
    row(id) {
      const task = get(id);
      if (task === undefined) return undefined;
      return toTaskRows(list(task.projectId)).find((row) => row.id === id);
    },
    replay(requestId) {
      const row = db
        .prepare("SELECT request_id, task_id, outcome FROM task_replays WHERE request_id = ?")
        .get(requestId);
      if (row === undefined) return undefined;
      return TaskReplaySchema.parse({
        requestId: row["request_id"],
        taskId: row["task_id"],
        outcome: row["outcome"],
      });
    },
    takenBy(threadId) {
      const row = db
        .prepare(
          `SELECT data FROM tasks WHERE taken_by = ?
           ORDER BY json_extract(data, '$.closed') IS NOT NULL,
             json_extract(data, '$.updatedAt') DESC LIMIT 1`,
        )
        .get(threadId);
      return row === undefined ? undefined : parseTask(row);
    },
    allTakenBy: (threadId) =>
      db.prepare("SELECT data FROM tasks WHERE taken_by = ?").all(threadId).map(parseTask),
    write(run) {
      depth += 1;
      try {
        return store.transaction(() => run(writer));
      } catch (error) {
        // A rolled-back write changed nothing.
        if (depth === 1) changed.clear();
        throw error;
      } finally {
        depth -= 1;
        if (depth === 0) flush();
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
