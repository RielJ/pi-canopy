/**
 * Task writes (tracker spec FR-T1–T8, FR-A1–A5): every write runs in the store's `exclusive`
 * queue, so a read-check-write never interleaves (two identical `file_task` calls make one task,
 * AC-A2). Writes with a `requestId` replay: the index remembers what each one returned.
 */
import { randomUUID } from "node:crypto";
import type { Tx } from "@earendil-works/pi-durable";
import type {
  Task,
  TaskClosed,
  TaskEdit,
  TaskFiledBy,
  TaskKind,
  TaskPriority,
  TaskRef,
  TaskRow,
} from "@pi-canopy/shared/tasks/task";
import { TaskSchema } from "@pi-canopy/shared/tasks/task";
import {
  findBlockerCycle,
  findDuplicateTasks,
  matchesTaskQuery,
  slugifyTaskTitle,
} from "@pi-canopy/shared/tasks/task-graph";
import { MAX_SEARCH_TASKS_RESULTS } from "@pi-canopy/shared/tasks/task-tools";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { firstLineTitle } from "@/features/threads/first-line-title";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { TaskReplay } from "./task-docs";
import type { ApplyTaskFields, NameTask } from "./task-fields";
import type { TaskStore, TaskWriter } from "./task-store";

export type TaskErrorCode =
  | "bad_request"
  | "not_found"
  | "conflict"
  | "cycle"
  | "task_taken"
  | "task_referenced"
  | "unknown_task"
  | "no_taken_task"
  /** The thread already holds a different task (FR-T3). */
  | "has_task"
  /** The task is Done or Dropped, so no thread can take it. */
  | "task_closed";

/**
 * Who takes a task. The task store records the holder either way; a Durable thread also mirrors
 * the task's id on its doc (`row` seeds that write), a pi node does not.
 */
export type TaskTaker =
  | { readonly kind: "thread"; readonly row: ThreadDoc }
  | { readonly kind: "node" };

export type TaskFailure = {
  readonly kind: "error";
  readonly code: TaskErrorCode;
  readonly message: string;
};
export type TaskResult = { readonly kind: "ok"; readonly task: TaskRow } | TaskFailure;
export type DeleteTaskResult = { readonly kind: "deleted" } | TaskFailure;
export type UndoFileResult =
  | { readonly kind: "undone"; readonly outcome: "deleted" | "dropped" }
  | TaskFailure;
export type FileTaskOutcome =
  | { readonly kind: "filed"; readonly task: TaskRow }
  | { readonly kind: "duplicate"; readonly matches: readonly TaskRow[] }
  | TaskFailure;

export type FileTaskInput = {
  readonly requestId: string;
  readonly projectId: string;
  readonly threadId: string;
  readonly title: string;
  readonly body: string;
  readonly kind: TaskKind;
  readonly tags?: TagList;
  /** SP-28: absent leaves the task unset. */
  readonly priority?: TaskPriority | undefined;
  /** Slugs of tasks in the same project. */
  readonly blockedBy?: readonly string[];
  readonly distinct?: boolean;
  readonly reason?: string;
  /** FR-G1: the thread takes the new task. Refused with `has_task` if it holds one. */
  readonly take?: boolean;
};

export type TaskService = {
  readonly store: TaskStore;
  /** `POST /projects/:id/tasks` (FR-R10): a user task from free text. */
  createFromText(input: {
    requestId: string;
    projectId: string;
    text: string;
    /**
     * Default `question`, which the model call may change. A kind given here is the caller's
     * choice and stays: Improve files a `feature` (FR-I2).
     */
    kind?: TaskKind;
    /** SP-27: the user's choice in the New task dialog. The model call never sets or clears it. */
    priority?: TaskPriority | undefined;
  }): Promise<TaskResult>;
  /** `file_task` (FR-A2). */
  fileTask(input: FileTaskInput): Promise<FileTaskOutcome>;
  /**
   * FR-R10: the model's fields for a task `createFromText` made, each kept only if no edit touched
   * that field since. `null` (the call failed) changes nothing. Applies once per task.
   */
  applyModelFields: ApplyTaskFields;
  patch(input: { requestId: string; taskId: string; edit: TaskEdit }): Promise<TaskResult>;
  close(input: { requestId: string; taskId: string; closed: TaskClosed }): Promise<TaskResult>;
  reopen(input: { requestId: string; taskId: string }): Promise<TaskResult>;
  remove(input: { requestId: string; taskId: string }): Promise<DeleteTaskResult>;
  addBlocker(input: { requestId: string; taskId: string; blockerId: string }): Promise<TaskResult>;
  removeBlocker(input: {
    requestId: string;
    taskId: string;
    blockerId: string;
  }): Promise<TaskResult>;
  undoFile(input: { requestId: string; taskId: string }): Promise<UndoFileResult>;
  /** `link_blocker` (FR-A3): `slug` waits on `blockedBySlug`, both in `projectId`. */
  linkBySlug(input: {
    requestId: string;
    projectId: string;
    slug: string;
    blockedBySlug: string;
  }): Promise<
    { readonly kind: "ok"; readonly task: TaskRow; readonly blocker: TaskRow } | TaskFailure
  >;
  /**
   * FR-T3: `threadId` takes `taskId`. The task's `takenBy` and the thread row's `taskId` change in
   * one commit. `task_taken` names the thread holding it.
   */
  takeTask(input: { taskId: string; threadId: string }): Promise<TaskResult>;
  /**
   * FR-R9: checks that `taskId` in `projectId` can be taken, then runs `create` with the task and a
   * `take` that marks it taken by the new thread inside `create`'s commit. The check and the commit
   * run in the exclusive queue, so no other take interleaves; a `create` that throws takes nothing.
   */
  takeOnCreate<R>(input: {
    taskId: string;
    projectId: string | undefined;
    create: (task: Task, take: (tx: Tx, threadId: string) => Promise<void>) => Promise<R>;
  }): Promise<{ readonly kind: "ok"; readonly result: R } | TaskFailure>;
  /**
   * `search_tasks` (FR-A1): open tasks of `projectId` only, most unblocks first, then newest, at
   * most `MAX_SEARCH_TASKS_RESULTS`.
   */
  search(input: {
    projectId: string;
    query?: string | undefined;
    kind?: TaskKind | undefined;
    state?: "ready" | "taken" | "waiting" | undefined;
  }): TaskRow[];
  /** `update_task` (FR-A4): edits the task `threadId` has taken, else `no_taken_task`. */
  updateTaken(input: {
    requestId: string;
    threadId: string;
    edit: Pick<TaskEdit, "body" | "kind" | "tags" | "priority">;
  }): Promise<TaskResult>;
};

type TagList = Task["tags"];

/** The fields FR-R10's model call may set. */
const MODEL_FIELDS = ["title", "kind", "tags"] as const;
type ModelField = (typeof MODEL_FIELDS)[number];

const isFailure = (value: Task | TaskFailure): value is TaskFailure => "code" in value;

const fail = (code: TaskErrorCode, message: string): TaskFailure => ({
  kind: "error",
  code,
  message,
});

/** The short reference tool results and rows carry. */
export function taskRef(row: TaskRow): TaskRef {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    kind: row.kind,
    state: row.state,
    unblocks: row.unblocks,
  };
}

/** The footer `file_task` appends to the body of a task filed as distinct (FR-A2). */
export function distinctFooter(reason: string): string {
  return `\n\n_Filed as distinct: ${reason}_`;
}

export function createTaskService({
  store,
  projectExists,
  taker,
  nameTask,
  now = Date.now,
  newId = randomUUID,
}: {
  store: TaskStore;
  /** Whether `projectId` names a project that is not removed. */
  projectExists: (projectId: string) => boolean;
  /** Who `threadId` is when it takes a task; undefined for an unknown or deleted id. */
  taker: (threadId: string) => TaskTaker | undefined;
  /** FR-R10: starts the background model call for a task `createFromText` made. */
  nameTask?: NameTask | undefined;
  now?: () => number;
  newId?: () => string;
}): TaskService {
  /**
   * FR-R10: the fields each task from `createFromText` still lets the model set. An edit removes
   * its field; `applyModelFields` removes the task. In memory only: the model call does not
   * outlive the process either.
   */
  const awaitingModel = new Map<string, Set<ModelField>>();

  function markEdited(taskId: string, edit: Partial<Record<ModelField, unknown>>): void {
    const fields = awaitingModel.get(taskId);
    if (fields === undefined) return;
    for (const field of MODEL_FIELDS) if (edit[field] !== undefined) fields.delete(field);
  }

  /** Points a Durable thread's doc at the task it took; a pi node has no doc to point. */
  async function mirrorTaken(
    writer: TaskWriter,
    threadId: string,
    takes: TaskTaker,
    taskId: string,
  ): Promise<void> {
    if (takes.kind === "node") return;
    const doc = await writer.tx.doc(ThreadDocs, threadId, takes.row);
    doc.taskId = taskId;
  }

  function rowOf(id: string): TaskResult {
    const row = store.row(id);
    return row === undefined ? fail("not_found", "No such task") : { kind: "ok", task: row };
  }

  /** The result an earlier write with `requestId` returned, or undefined for a new request. */
  function replayed(requestId: string): TaskReplay | undefined {
    return store.replay(requestId);
  }

  /**
   * Replaces the stored task `taskId` with `change(task)` (or fails), records `requestId`, and
   * returns the row. Runs in the exclusive queue; replays first. `change` gets the task as the
   * commit reads it, so a write from outside the store that landed meanwhile is kept.
   */
  function update(
    requestId: string,
    taskId: string,
    change: (task: Task) => Task | TaskFailure,
    within?: (writer: TaskWriter, next: Task) => Promise<void>,
  ): Promise<TaskResult> {
    return store.exclusive(async () => {
      if (replayed(requestId) !== undefined) return rowOf(taskId);
      if (store.get(taskId) === undefined) return fail("not_found", "No such task");
      const failure = await store.write(async (writer): Promise<TaskFailure | null> => {
        const task = await writer.current(taskId);
        if (task === undefined) return fail("not_found", "No such task");
        const changed = change(task);
        if (isFailure(changed)) return changed;
        const parsed = TaskSchema.safeParse({ ...changed, updatedAt: now() });
        if (!parsed.success) {
          return fail("bad_request", parsed.error.issues[0]?.message ?? "invalid");
        }
        await writer.put(parsed.data);
        await within?.(writer, parsed.data);
        await writer.remember({ requestId, taskId, outcome: "task" });
        return null;
      });
      return failure ?? rowOf(taskId);
    });
  }

  /** Builds and writes a new task. Call inside `exclusive`. */
  async function create(input: {
    requestId: string;
    projectId: string;
    title: string;
    body: string;
    kind: TaskKind;
    tags: TagList;
    priority?: TaskPriority | undefined;
    blockedBy: string[];
    filedBy: TaskFiledBy;
    /** `file_task` `take: true`: the thread takes the task in the creating commit (FR-G1). */
    takenBy?: { readonly threadId: string; readonly taker: TaskTaker };
  }): Promise<TaskResult> {
    const slugs = new Set(store.list(input.projectId).map((task) => task.slug));
    const at = now();
    const parsed = TaskSchema.safeParse({
      id: newId(),
      projectId: input.projectId,
      slug: slugifyTaskTitle(input.title, slugs),
      title: input.title,
      body: input.body,
      kind: input.kind,
      tags: input.tags,
      ...(input.priority === undefined ? {} : { priority: input.priority }),
      blockedBy: input.blockedBy,
      takenBy: input.takenBy?.threadId ?? null,
      threads: input.takenBy === undefined ? [] : [input.takenBy.threadId],
      closed: null,
      filedBy: input.filedBy,
      createdAt: at,
      updatedAt: at,
    } satisfies Task);
    if (!parsed.success) return fail("bad_request", parsed.error.issues[0]?.message ?? "invalid");
    const task = parsed.data;
    await store.write(async (writer) => {
      await writer.put(task);
      if (input.takenBy !== undefined) {
        await mirrorTaken(writer, input.takenBy.threadId, input.takenBy.taker, task.id);
      }
      await writer.remember({ requestId: input.requestId, taskId: task.id, outcome: "task" });
    });
    return rowOf(task.id);
  }

  /** Who is about to take a task, or why it cannot take one. */
  function takerOf(
    threadId: string,
  ): { readonly kind: "ok"; readonly taker: TaskTaker } | TaskFailure {
    const found = taker(threadId);
    if (found === undefined) return fail("not_found", "No such thread");
    const held = store.takenBy(threadId);
    if (held !== undefined) {
      return fail("has_task", `This thread has already taken task ${held.slug}`);
    }
    return { kind: "ok", taker: found };
  }

  /** Why no thread may take `task` now (FR-T3), or null when one may. */
  function takeRefusal(task: Task): TaskFailure | null {
    // A Done task keeps `takenBy`, so check `closed` first.
    if (task.closed !== null) return fail("task_closed", `Task ${task.slug} is ${task.closed}`);
    if (task.takenBy !== null) {
      return fail("task_taken", `Task ${task.slug} is taken by thread ${task.takenBy}`);
    }
    return null;
  }

  function takenTask(task: Task, threadId: string): Task {
    return {
      ...task,
      takenBy: threadId,
      threads: task.threads.includes(threadId) ? task.threads : [...task.threads, threadId],
      updatedAt: now(),
    };
  }

  /** Why `task` cannot be deleted (FR-A5), or null when it can. */
  function deleteBlocker(task: Task): string | null {
    if (task.threads.length > 0) return "The task has been taken by a thread";
    const waiting = store.list(task.projectId).find((other) => other.blockedBy.includes(task.id));
    return waiting === undefined ? null : `Task ${waiting.slug} waits on it`;
  }

  /** `taskId` waits on `blockerId`; both are stored. Fails on a cycle or a foreign project. */
  function linkCheck(task: Task, blocker: Task): TaskFailure | null {
    if (blocker.projectId !== task.projectId) {
      return fail("bad_request", "The blocker belongs to another project");
    }
    const cycle = findBlockerCycle(store.list(task.projectId), task.id, blocker.id);
    if (cycle !== null) {
      const slugs = cycle.map((id) => store.get(id)?.slug ?? id);
      return fail("cycle", `Linking would close a cycle: ${slugs.join(" → ")}`);
    }
    return null;
  }

  return {
    store,

    createFromText({ requestId, projectId, text, kind, priority }) {
      return store.exclusive(async () => {
        const replay = replayed(requestId);
        if (replay !== undefined) return rowOf(replay.taskId);
        if (!projectExists(projectId)) return fail("not_found", "No such project");
        const created = await create({
          requestId,
          projectId,
          title: firstLineTitle(text).slice(0, 120) || "Untitled task",
          body: text.trim(),
          kind: kind ?? "question",
          tags: [],
          priority,
          blockedBy: [],
          filedBy: { kind: "user" },
        });
        if (created.kind === "ok" && nameTask !== undefined) {
          const open = new Set(MODEL_FIELDS);
          if (kind !== undefined) open.delete("kind");
          awaitingModel.set(created.task.id, open);
          nameTask({ taskId: created.task.id, projectId, text });
        }
        return created;
      });
    },

    applyModelFields({ taskId, fields }) {
      return store.exclusive(async () => {
        const open = awaitingModel.get(taskId);
        awaitingModel.delete(taskId);
        const cached = store.get(taskId);
        if (cached === undefined) return "not_found";
        if (open === undefined || fields === null) return "kept";
        const changed = {
          ...(open.has("title") ? { title: fields.title } : {}),
          ...(open.has("kind") ? { kind: fields.kind } : {}),
          ...(open.has("tags") ? { tags: [...fields.tags] } : {}),
        };
        const next: Task = { ...cached, ...changed };
        const same =
          next.title === cached.title &&
          next.kind === cached.kind &&
          next.tags.join("\n") === cached.tags.join("\n");
        if (same) return "kept";
        return store.write(async (writer) => {
          const task = await writer.current(taskId);
          if (task === undefined) return "not_found";
          const parsed = TaskSchema.safeParse({ ...task, ...changed, updatedAt: now() });
          if (!parsed.success) return "kept";
          await writer.put(parsed.data);
          return "updated";
        });
      });
    },

    fileTask(input) {
      return store.exclusive(async (): Promise<FileTaskOutcome> => {
        const replay = replayed(input.requestId);
        if (replay !== undefined) {
          const row = store.row(replay.taskId);
          return row === undefined
            ? fail("not_found", "The filed task is gone")
            : { kind: "filed", task: row };
        }
        const tasks = store.list(input.projectId);
        const blockedBy: string[] = [];
        for (const slug of input.blockedBy ?? []) {
          const blocker = tasks.find((task) => task.slug === slug);
          if (blocker === undefined) return fail("unknown_task", `No task with slug ${slug}`);
          if (!blockedBy.includes(blocker.id)) blockedBy.push(blocker.id);
        }
        const takes = input.take === true ? takerOf(input.threadId) : undefined;
        if (takes?.kind === "error") return takes;
        const distinct = input.distinct === true && input.reason !== undefined;
        if (!distinct) {
          const matches = findDuplicateTasks(input.title, store.rows(input.projectId));
          // A duplicate takes nothing.
          if (matches.length > 0) return { kind: "duplicate", matches };
        }
        const created = await create({
          requestId: input.requestId,
          projectId: input.projectId,
          title: input.title,
          body:
            distinct && input.reason !== undefined
              ? `${input.body}${distinctFooter(input.reason)}`
              : input.body,
          kind: input.kind,
          tags: input.tags ?? [],
          priority: input.priority,
          blockedBy,
          filedBy: { kind: "thread", threadId: input.threadId },
          ...(takes === undefined
            ? {}
            : { takenBy: { threadId: input.threadId, taker: takes.taker } }),
        });
        return created.kind === "ok" ? { kind: "filed", task: created.task } : created;
      });
    },

    patch({ requestId, taskId, edit }) {
      return update(requestId, taskId, (task) => {
        markEdited(taskId, edit);
        const { priority: _previous, ...rest } = task;
        // SP-26: undefined keeps the priority, null removes the field, a level sets it.
        const base = edit.priority === null ? rest : task;
        return {
          ...base,
          ...(edit.title === undefined ? {} : { title: edit.title }),
          ...(edit.body === undefined ? {} : { body: edit.body }),
          ...(edit.kind === undefined ? {} : { kind: edit.kind }),
          ...(edit.tags === undefined ? {} : { tags: edit.tags }),
          ...(edit.priority === undefined || edit.priority === null
            ? {}
            : { priority: edit.priority }),
        };
      });
    },

    close({ requestId, taskId, closed }) {
      return update(requestId, taskId, (task) => ({ ...task, closed }));
    },

    reopen({ requestId, taskId }) {
      return update(requestId, taskId, (task) => ({ ...task, closed: null }));
    },

    remove({ requestId, taskId }) {
      return store.exclusive(async (): Promise<DeleteTaskResult> => {
        const replay = replayed(requestId);
        if (replay?.outcome === "deleted") return { kind: "deleted" };
        const task = store.get(taskId);
        if (task === undefined) return fail("not_found", "No such task");
        const blocker = deleteBlocker(task);
        if (blocker !== null) return fail("task_referenced", blocker);
        await store.write(async (writer) => {
          await writer.remove(task);
          await writer.remember({ requestId, taskId, outcome: "deleted" });
        });
        return { kind: "deleted" };
      });
    },

    addBlocker({ requestId, taskId, blockerId }) {
      return update(requestId, taskId, (task) => {
        if (task.blockedBy.includes(blockerId)) return task;
        const blocker = store.get(blockerId);
        if (blocker === undefined) return fail("not_found", "No such blocker task");
        return linkCheck(task, blocker) ?? { ...task, blockedBy: [...task.blockedBy, blockerId] };
      });
    },

    removeBlocker({ requestId, taskId, blockerId }) {
      return update(requestId, taskId, (task) => ({
        ...task,
        blockedBy: task.blockedBy.filter((id) => id !== blockerId),
      }));
    },

    undoFile({ requestId, taskId }) {
      return store.exclusive(async (): Promise<UndoFileResult> => {
        const replay = replayed(requestId);
        if (replay?.outcome === "deleted" || replay?.outcome === "dropped") {
          return { kind: "undone", outcome: replay.outcome };
        }
        const task = store.get(taskId);
        if (task === undefined) return fail("not_found", "No such task");
        if (deleteBlocker(task) === null) {
          await store.write(async (writer) => {
            await writer.remove(task);
            await writer.remember({ requestId, taskId, outcome: "deleted" });
          });
          return { kind: "undone", outcome: "deleted" };
        }
        await store.write(async (writer) => {
          const fresh = (await writer.current(taskId)) ?? task;
          await writer.put({ ...fresh, closed: "dropped", updatedAt: now() });
          await writer.remember({ requestId, taskId, outcome: "dropped" });
        });
        return { kind: "undone", outcome: "dropped" };
      });
    },

    linkBySlug({ requestId, projectId, slug, blockedBySlug }) {
      const tasks = store.list(projectId);
      const task = tasks.find((t) => t.slug === slug);
      const blocker = tasks.find((t) => t.slug === blockedBySlug);
      if (task === undefined)
        return Promise.resolve(fail("unknown_task", `No task with slug ${slug}`));
      if (blocker === undefined) {
        return Promise.resolve(fail("unknown_task", `No task with slug ${blockedBySlug}`));
      }
      return this.addBlocker({ requestId, taskId: task.id, blockerId: blocker.id }).then(
        (result) => {
          if (result.kind === "error") return result;
          const blockerRow = store.row(blocker.id);
          if (blockerRow === undefined) return fail("not_found", "The blocker task is gone");
          return { kind: "ok", task: result.task, blocker: blockerRow };
        },
      );
    },

    takeOnCreate({ taskId, projectId, create }) {
      return store.exclusive(async () => {
        const task = store.get(taskId);
        if (task === undefined || (projectId !== undefined && task.projectId !== projectId)) {
          return fail("not_found", "No such task in this project");
        }
        const refused = takeRefusal(task);
        if (refused !== null) return refused;
        const result = await store.writeVia((attach) =>
          create(task, async (tx, threadId) => {
            const writer = await attach(tx);
            await writer.put(takenTask((await writer.current(task.id)) ?? task, threadId));
          }),
        );
        return { kind: "ok", result };
      });
    },

    takeTask({ taskId, threadId }) {
      return store.exclusive(async () => {
        const task = store.get(taskId);
        if (task === undefined) return fail("not_found", "No such task");
        if (task.takenBy === threadId) return rowOf(taskId);
        const refused = takeRefusal(task);
        if (refused !== null) return refused;
        const takes = takerOf(threadId);
        if (takes.kind === "error") return takes;
        const late = await store.write(async (writer): Promise<TaskFailure | null> => {
          const fresh = await writer.current(taskId);
          if (fresh === undefined) return fail("not_found", "No such task");
          const lateRefusal = takeRefusal(fresh);
          if (lateRefusal !== null) return lateRefusal;
          await writer.put(takenTask(fresh, threadId));
          await mirrorTaken(writer, threadId, takes.taker, taskId);
          return null;
        });
        return late ?? rowOf(taskId);
      });
    },

    search({ projectId, query, kind, state }) {
      return store
        .rows(projectId)
        .filter(
          (row) =>
            row.closed === null &&
            (kind === undefined || row.kind === kind) &&
            (state === undefined || row.state === state) &&
            (query === undefined || matchesTaskQuery(row, query)),
        )
        .sort((a, b) => b.unblocks - a.unblocks || b.createdAt - a.createdAt)
        .slice(0, MAX_SEARCH_TASKS_RESULTS);
    },

    updateTaken({ requestId, threadId, edit }) {
      const replay = replayed(requestId);
      if (replay !== undefined) return Promise.resolve(rowOf(replay.taskId));
      const task = store.takenBy(threadId);
      if (task === undefined) {
        return Promise.resolve(fail("no_taken_task", "This thread has not taken a task"));
      }
      return this.patch({ requestId, taskId: task.id, edit });
    },
  };
}
