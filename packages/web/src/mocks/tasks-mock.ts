import type { TasksPatchMessage } from "@pi-canopy/shared/sync/sync";
import {
  MAX_TASK_BLOCKERS,
  MAX_TASK_TITLE_LENGTH,
  type Task,
  type TaskFiledBy,
  type TaskKind,
  type TaskClosed,
  type TaskPriority,
  type TaskRow,
} from "@pi-canopy/shared/tasks/task";
import { findBlockerCycle, slugifyTaskTitle, toTaskRows } from "@pi-canopy/shared/tasks/task-graph";
import { mockContractRoute, mockError, type MockErrorResponse } from "./mock-route";

/**
 * The mock task API (tracker spec FR-T1–T8, FR-A5, FR-R10, FR-R11): the ten task routes and the
 * `tasks` sync topic, with the server's rules. State is derived with `toTaskRows`, never stored.
 */

/** What the task routes read and write. */
export interface TasksMockState {
  /** Every project's tasks, in creation order. */
  tasks: Task[];
}

export function tasksMockState(options: { tasks?: readonly Task[] }): TasksMockState {
  return { tasks: structuredClone([...(options.tasks ?? [])]) };
}

/** A refused request: the error the server sends. A class, so a reply narrows with `instanceof`. */
export class Refusal {
  constructor(readonly error: Parameters<typeof mockError>[0]) {}
}

/** The rows of one project, with derived state and unblocks count. */
export function projectTaskRows(state: TasksMockState, projectId: string): TaskRow[] {
  return toTaskRows(state.tasks.filter((t) => t.projectId === projectId));
}

/** The first frame after a `tasks` subscribe: every task of the project. */
export function tasksResetMessage(state: TasksMockState, projectId: string): TasksPatchMessage {
  return {
    type: "tasks.patch",
    projectId,
    reset: true,
    upsert: projectTaskRows(state, projectId),
    removeIds: [],
  };
}

/** FR-R8, FR-A5: a task ever taken, or listed in another task's `blockedBy`, cannot be deleted. */
export function isTaskReferenced(state: TasksMockState, task: Task): boolean {
  return (
    task.threads.length > 0 ||
    state.tasks.some((t) => t.id !== task.id && t.blockedBy.includes(task.id))
  );
}

/** The placeholder title of a free-text task (FR-R10): its first non-empty line, cut to fit. */
export function placeholderTitle(text: string): string {
  const line =
    text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "";
  if (line.length <= MAX_TASK_TITLE_LENGTH) return line;
  const cut = line.slice(0, MAX_TASK_TITLE_LENGTH - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const notFound = () => new Refusal({ status: 404, code: "not_found", message: "No such task" });

/**
 * The task routes. Every write replays by `requestId` (the first reply, no second change) and,
 * when it changes something, sends `push` a `tasks.patch` with the changed rows plus every row
 * whose derived `state` or `unblocks` moved.
 */
export function createTasksMock({
  state,
  wait,
  push,
  now = Date.now,
}: {
  state: TasksMockState;
  wait: () => Promise<void>;
  push: (message: TasksPatchMessage) => void;
  now?: () => number;
}) {
  let nextId = 1;

  const find = (id: string) => state.tasks.find((t) => t.id === id);

  function newId(): string {
    for (;;) {
      const id = `task-${nextId}`;
      nextId += 1;
      if (find(id) === undefined) return id;
    }
  }

  /**
   * Runs `change` on one project's tasks and pushes what moved: rows in `changed`, rows whose
   * derived fields changed, and ids no longer present.
   */
  function commit(projectId: string, changed: ReadonlySet<string>, change: () => void): void {
    const before = new Map(projectTaskRows(state, projectId).map((row) => [row.id, row]));
    change();
    const after = projectTaskRows(state, projectId);
    const upsert = after.filter((row) => {
      const old = before.get(row.id);
      return (
        changed.has(row.id) ||
        old === undefined ||
        old.state !== row.state ||
        old.unblocks !== row.unblocks
      );
    });
    const kept = new Set(after.map((row) => row.id));
    const removeIds = [...before.keys()].filter((id) => !kept.has(id));
    if (upsert.length === 0 && removeIds.length === 0) return;
    push({ type: "tasks.patch", projectId, reset: false, upsert, removeIds });
  }

  /** Replaces one stored task and pushes the patch. */
  function update(task: Task, patch: Partial<Task>): Task {
    const next: Task = { ...task, ...patch, updatedAt: now() };
    commit(task.projectId, new Set([task.id]), () => {
      state.tasks = state.tasks.map((t) => (t.id === task.id ? next : t));
    });
    return next;
  }

  function remove(task: Task): void {
    commit(task.projectId, new Set(), () => {
      state.tasks = state.tasks.filter((t) => t.id !== task.id);
    });
  }

  const rowOf = (task: Task): TaskRow => {
    const row = projectTaskRows(state, task.projectId).find((r) => r.id === task.id);
    if (row === undefined) throw new Error(`task ${task.id} has no row`);
    return row;
  };

  /**
   * One route's writes: each waits, replays a known `requestId` with its first reply, else runs.
   * A {@link Refusal} becomes a {@link mockError} and is not remembered, so a retry runs again.
   */
  function writer<T extends object>() {
    const replies = new Map<string, T>();
    return async (requestId: string, run: () => T | Refusal): Promise<T | MockErrorResponse> => {
      await wait();
      const replayed = replies.get(requestId);
      if (replayed !== undefined) return replayed;
      const reply = run();
      if (reply instanceof Refusal) return mockError(reply.error);
      replies.set(requestId, reply);
      return reply;
    };
  }
  type One = { task: TaskRow };
  const writes = {
    create: writer<One>(),
    patch: writer<One>(),
    close: writer<One>(),
    reopen: writer<One>(),
    link: writer<One>(),
    unlink: writer<One>(),
    delete: writer<{ ok: true }>(),
    addBlocker: writer<One>(),
    removeBlocker: writer<One>(),
    undoFile: writer<{ outcome: "deleted" | "dropped" }>(),
  };

  /** A task by id, or 404. */
  const withTask = <T>(id: string, run: (task: Task) => T | Refusal): T | Refusal => {
    const task = find(id);
    return task === undefined ? notFound() : run(task);
  };

  /**
   * FR-T3: `threadId` takes the task. There is no HTTP take route: root creation (FR-R9)
   * takes one. Like the server, a task in another project is 404, a closed
   * task 409 `conflict`, and a task held by another thread 409 `task_taken`, naming the holder.
   */
  function take(taskId: string, threadId: string, projectId?: string): { task: TaskRow } | Refusal {
    return withTask(taskId, (task) => {
      if (projectId !== undefined && task.projectId !== projectId) {
        return new Refusal({
          status: 404,
          code: "not_found",
          message: "No such task in this project",
        });
      }
      // A Done task keeps `takenBy`, so check `closed` first.
      if (task.closed !== null) {
        return new Refusal({
          status: 409,
          code: "conflict",
          message: `Task ${task.slug} is ${task.closed}`,
        });
      }
      if (task.takenBy !== null && task.takenBy !== threadId) {
        return new Refusal({
          status: 409,
          code: "task_taken",
          message: `Thread ${task.takenBy} has taken "${task.title}"`,
        });
      }
      if (task.takenBy === threadId) return { task: rowOf(task) };
      const threads = task.threads.includes(threadId) ? task.threads : [...task.threads, threadId];
      return { task: rowOf(update(task, { takenBy: threadId, threads })) };
    });
  }

  /**
   * Files a task from free text (FR-R10): its first line is the title. Used by the `createTask`
   * route and a root's first turn on a new task (FR-G1).
   */
  function file(input: {
    projectId: string;
    text: string;
    kind: TaskKind;
    filedBy: TaskFiledBy;
    priority?: TaskPriority | undefined;
  }): TaskRow {
    const slugs = new Set(
      state.tasks.filter((t) => t.projectId === input.projectId).map((t) => t.slug),
    );
    const title = placeholderTitle(input.text);
    const at = now();
    const task: Task = {
      id: newId(),
      projectId: input.projectId,
      slug: slugifyTaskTitle(title, slugs),
      title,
      body: input.text,
      kind: input.kind,
      tags: [],
      ...(input.priority === undefined ? {} : { priority: input.priority }),
      blockedBy: [],
      takenBy: null,
      threads: [],
      closed: null,
      filedBy: input.filedBy,
      createdAt: at,
      updatedAt: at,
    };
    commit(input.projectId, new Set([task.id]), () => {
      state.tasks = [...state.tasks, task];
    });
    return rowOf(task);
  }

  const handlers = [
    mockContractRoute("listTasks", async ({ params }) => {
      await wait();
      return { tasks: projectTaskRows(state, params.id) };
    }),

    mockContractRoute("getTask", async ({ params }) => {
      await wait();
      const task = find(params.id);
      return task === undefined ? mockError(notFound().error) : { task: rowOf(task) };
    }),

    // FR-R10: created at once with the first line as its title and kind `question`.
    mockContractRoute(
      "createTask",
      ({ params, body }) =>
        writes.create(body.requestId, () => ({
          task: file({
            projectId: params.id,
            text: body.text,
            kind: "question",
            filedBy: { kind: "user" },
            priority: body.priority,
          }),
        })),
      { status: 201 },
    ),

    // FR-T8. The slug stays: links and agent arguments name it.
    mockContractRoute("patchTask", ({ params, body }) =>
      writes.patch(body.requestId, () =>
        withTask(params.id, (task) => {
          const { title, body: text, kind, tags, priority } = body.edit;
          // SP-26: null clears the field, so drop it before the merge.
          const { priority: _old, ...unset } = task;
          const base = priority === null ? unset : task;
          return {
            task: rowOf(
              update(base, {
                ...(title === undefined ? {} : { title }),
                ...(text === undefined ? {} : { body: text }),
                ...(kind === undefined ? {} : { kind }),
                ...(tags === undefined ? {} : { tags }),
                ...(priority === undefined || priority === null ? {} : { priority }),
              }),
            ),
          };
        }),
      ),
    ),

    // FR-T5: closing a taken task does not stop its thread, so `takenBy` stays.
    mockContractRoute("closeTask", ({ params, body }) =>
      writes.close(body.requestId, () =>
        withTask(params.id, (task) => ({ task: rowOf(update(task, { closed: body.closed })) })),
      ),
    ),

    mockContractRoute("reopenTask", ({ params, body }) =>
      writes.reopen(body.requestId, () =>
        withTask(params.id, (task) => ({ task: rowOf(update(task, { closed: null })) })),
      ),
    ),

    mockContractRoute("linkTask", ({ params, body }) =>
      writes.link(body.requestId, () => take(params.id, body.threadId)),
    ),

    mockContractRoute("unlinkTask", ({ params, body }) =>
      writes.unlink(body.requestId, () =>
        withTask(params.id, (task) => ({ task: rowOf(update(task, { takenBy: null })) })),
      ),
    ),

    mockContractRoute("deleteTask", ({ params, body }) =>
      writes.delete(body.requestId, () =>
        withTask(params.id, (task): { ok: true } | Refusal => {
          if (isTaskReferenced(state, task)) {
            return new Refusal({
              status: 409,
              code: "task_referenced",
              message: `"${task.title}" was taken or another task waits on it; close it instead`,
            });
          }
          remove(task);
          return { ok: true };
        }),
      ),
    ),

    // FR-T6: a link that closes a cycle is refused with `cycle`, naming it by slug.
    mockContractRoute("addTaskBlocker", ({ params, body }) =>
      writes.addBlocker(body.requestId, () =>
        withTask(params.id, (task) => {
          const blocker = find(body.blockerId);
          if (blocker === undefined || blocker.projectId !== task.projectId) return notFound();
          if (task.blockedBy.includes(blocker.id)) return { task: rowOf(task) };
          const cycle = findBlockerCycle(state.tasks, task.id, blocker.id);
          if (cycle !== null) {
            const slugs = cycle.map((id) => find(id)?.slug ?? id);
            return new Refusal({
              status: 409,
              code: "cycle",
              message: `That link closes a cycle: ${slugs.join(" → ")}`,
            });
          }
          if (task.blockedBy.length >= MAX_TASK_BLOCKERS) {
            return new Refusal({
              status: 400,
              code: "bad_request",
              message: `A task waits on at most ${MAX_TASK_BLOCKERS} tasks`,
            });
          }
          return { task: rowOf(update(task, { blockedBy: [...task.blockedBy, blocker.id] })) };
        }),
      ),
    ),

    mockContractRoute("removeTaskBlocker", ({ params, body }) =>
      writes.removeBlocker(body.requestId, () =>
        withTask(params.id, (task) => {
          if (!task.blockedBy.includes(params.blockerId)) return { task: rowOf(task) };
          const blockedBy = task.blockedBy.filter((id) => id !== params.blockerId);
          return { task: rowOf(update(task, { blockedBy })) };
        }),
      ),
    ),

    // FR-A5: delete when Delete would succeed, else close as dropped.
    mockContractRoute("undoFileTask", ({ params, body }) =>
      writes.undoFile(body.requestId, () =>
        withTask(params.id, (task): { outcome: "deleted" | "dropped" } => {
          if (isTaskReferenced(state, task)) {
            if (task.closed !== "dropped") update(task, { closed: "dropped" });
            return { outcome: "dropped" };
          }
          remove(task);
          return { outcome: "deleted" };
        }),
      ),
    ),
  ];

  /**
   * Close a tree (`POST /threads/:id/close-tree`) closes the task it took, or Reopen puts back
   * what it was; `takenBy` stays. Returns the task's `closed` before, or undefined for no task.
   */
  function setClosed(taskId: string, closed: TaskClosed | null): TaskClosed | null | undefined {
    const task = find(taskId);
    if (task === undefined) return undefined;
    if (task.closed !== closed) update(task, { closed });
    return task.closed;
  }

  return { handlers, take, file, setClosed };
}
