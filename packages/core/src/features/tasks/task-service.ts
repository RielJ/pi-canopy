/**
 * Task writes (tracker spec FR-T1–T8, FR-A1–A5). Each write is one store transaction, so a
 * read-check-write never interleaves (two identical `file_task` calls make one task, AC-A2).
 * Writes with a `requestId` replay: the store remembers what each one returned.
 *
 * Everything here is synchronous: the store is SQLite. Only the model's task fields
 * (`task-fields.ts`) arrive later, through `applyModelFields`.
 */
import { randomUUID } from "node:crypto";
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
import { MAX_TASK_BODY_LENGTH, TaskSchema } from "@pi-canopy/shared/tasks/task";
import {
  findBlockerCycle,
  findDuplicateTasks,
  matchesTaskQuery,
  slugifyTaskTitle,
} from "@pi-canopy/shared/tasks/task-graph";
import type { ApplyTaskFields, NameTask } from "./task-fields";
import type { TaskReplay, TaskStore, TaskWriter } from "./task-store";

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

export type TaskFailure = {
  readonly kind: "error";
  readonly code: TaskErrorCode;
  readonly message: string;
};
export type TaskResult = { readonly kind: "ok"; readonly task: TaskRow } | TaskFailure;
export type DeleteTaskResult = { readonly kind: "deleted" } | TaskFailure;
export type UndoFileResult =
  { readonly kind: "undone"; readonly outcome: "deleted" | "dropped" } | TaskFailure;
export type FileTaskOutcome =
  | { readonly kind: "filed"; readonly task: TaskRow }
  | { readonly kind: "duplicate"; readonly matches: readonly TaskRow[] }
  | TaskFailure;

type TagList = Task["tags"];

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

/** The most tasks `search` returns when the caller gives no limit. */
export const DEFAULT_SEARCH_LIMIT = 20;

export type TaskService = {
  readonly store: TaskStore;
  /** `POST /projects/:id/tasks` (FR-R10): a user task from free text. */
  createFromText(input: {
    requestId: string;
    projectId: string;
    text: string;
    /** SP-27: the user's choice in the New task dialog. The model call never sets or clears it. */
    priority?: TaskPriority | undefined;
  }): TaskResult;
  /** `file_task` (FR-A2). */
  fileTask(input: FileTaskInput): FileTaskOutcome;
  /**
   * FR-R10: the model's fields for a task `createFromText` made, each kept only if no edit touched
   * that field since. `null` (the call failed) changes nothing. Applies once per task.
   */
  applyModelFields: ApplyTaskFields;
  patch(input: { requestId: string; taskId: string; edit: TaskEdit }): TaskResult;
  close(input: { requestId: string; taskId: string; closed: TaskClosed }): TaskResult;
  reopen(input: { requestId: string; taskId: string }): TaskResult;
  remove(input: { requestId: string; taskId: string }): DeleteTaskResult;
  addBlocker(input: { requestId: string; taskId: string; blockerId: string }): TaskResult;
  removeBlocker(input: { requestId: string; taskId: string; blockerId: string }): TaskResult;
  undoFile(input: { requestId: string; taskId: string }): UndoFileResult;
  /** `link_blocker` (FR-A3): `slug` waits on `blockedBySlug`, both in `projectId`. */
  linkBySlug(input: {
    requestId: string;
    projectId: string;
    slug: string;
    blockedBySlug: string;
  }): { readonly kind: "ok"; readonly task: TaskRow; readonly blocker: TaskRow } | TaskFailure;
  /** `close_task`: marks `slug` of `projectId` Done and adds `note` to its body. */
  finishBySlug(input: {
    requestId: string;
    projectId: string;
    slug: string;
    note: string;
  }): TaskResult | { readonly kind: "already_done" };
  /** FR-T3: `threadId` takes `taskId`. `task_taken` names the thread holding it. */
  takeTask(input: { taskId: string; threadId: string }): TaskResult;
  /** Takes `taskId` from the thread that holds it. The task still names it as a past one. */
  unlinkThread(input: { taskId: string }): TaskResult;
  /** Whether a new thread of `projectId` could take `taskId` now. Takes nothing. */
  checkTake(input: { taskId: string; projectId: string | undefined }): TaskFailure | null;
  /**
   * FR-R9: checks that `taskId` in `projectId` can be taken, then runs `create` with the task and a
   * `take` that marks it taken by the new thread. All of it is one transaction, so no other take
   * interleaves; a `create` that throws takes nothing.
   */
  takeOnCreate<R>(input: {
    taskId: string;
    projectId: string | undefined;
    create: (task: Task, take: (threadId: string) => void) => R;
  }): { readonly kind: "ok"; readonly result: R } | TaskFailure;
  /** FR-T4: the task a thread took goes Done, back to Ready, or open again with it. */
  followThread(input: { threadId: string; event: ThreadTaskEvent }): void;
  /** The thread's work is in base: says so on each task an agent closed before that. Once. */
  noteMerged(threadId: string): void;
  /** `search_tasks` (FR-A1): open tasks of `projectId` only, most unblocks first, then newest. */
  search(input: {
    projectId: string;
    query?: string | undefined;
    kind?: TaskKind | undefined;
    state?: "ready" | "taken" | "waiting" | undefined;
    limit?: number | undefined;
  }): TaskRow[];
  /** `update_task` (FR-A4): edits the task `threadId` has taken, else `no_taken_task`. */
  updateTaken(input: {
    requestId: string;
    threadId: string;
    edit: Pick<TaskEdit, "body" | "kind" | "tags" | "priority">;
  }): TaskResult;
};

export type ThreadTaskEvent = "completed" | "dropped" | "reopened";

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

const CLOSED_BY_AGENT = "\n\n**Closed by an agent:** ";

/** What `close_task` appends to the body, so the user can check why an agent closed the task. */
export function closedFooter(note: string): string {
  return `${CLOSED_BY_AGENT}${note}`;
}

/** Follows an agent's closing note, which was written before the merge and can say so. */
const MERGED_FOOTER = "\n\n**Merged:** this work is in the base branch now.";

/** A `/skill:name` reference: the token is not part of a task's name. */
const SKILL_REF = /(?<![^\s(])\/skill:[A-Za-z0-9][\w-]*/g;

/** A task's placeholder title: the text's first line without `/skill:` references, cut to 120. */
export function placeholderTitle(text: string): string {
  const line = text.trim().split(/\r?\n/, 1)[0] ?? "";
  const bare = line
    .replace(SKILL_REF, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return Array.from((bare || line).trim())
    .slice(0, 120)
    .join("")
    .trimEnd();
}

export function createTaskService({
  store,
  projectExists,
  threadExists,
  nameTask,
  now = Date.now,
  newId = randomUUID,
}: {
  store: TaskStore;
  /** Whether `projectId` names a project that is not removed. */
  projectExists: (projectId: string) => boolean;
  /** Whether `threadId` is a thread that may take a task. */
  threadExists: (threadId: string) => boolean;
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

  function rowOf(id: string): TaskResult {
    const row = store.row(id);
    return row === undefined ? fail("not_found", "No such task") : { kind: "ok", task: row };
  }

  /**
   * Replaces the stored task `taskId` with `change(task)` (or fails), records `requestId`, and
   * returns the row. Replays first.
   */
  function update(
    requestId: string,
    taskId: string,
    change: (task: Task) => Task | TaskFailure,
  ): TaskResult {
    return store.write((writer) => {
      if (store.replay(requestId) !== undefined) return rowOf(taskId);
      const task = writer.current(taskId);
      if (task === undefined) return fail("not_found", "No such task");
      const changed = change(task);
      if (isFailure(changed)) return changed;
      const parsed = TaskSchema.safeParse({ ...changed, updatedAt: now() });
      if (!parsed.success) {
        return fail("bad_request", parsed.error.issues[0]?.message ?? "invalid");
      }
      writer.put(parsed.data);
      writer.remember({ requestId, taskId, outcome: "task" });
      return rowOf(taskId);
    });
  }

  /** Builds and writes a new task. Call inside `store.write`. */
  function create(
    writer: TaskWriter,
    input: {
      requestId: string;
      projectId: string;
      title: string;
      body: string;
      kind: TaskKind;
      tags: TagList;
      priority?: TaskPriority | undefined;
      blockedBy: string[];
      filedBy: TaskFiledBy;
      /** `file_task` `take: true`: the thread takes the task in the creating write (FR-G1). */
      takenBy?: string;
    },
  ): TaskResult {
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
      takenBy: input.takenBy ?? null,
      threads: input.takenBy === undefined ? [] : [input.takenBy],
      closed: null,
      filedBy: input.filedBy,
      createdAt: at,
      updatedAt: at,
    } satisfies Task);
    if (!parsed.success) return fail("bad_request", parsed.error.issues[0]?.message ?? "invalid");
    const task = parsed.data;
    writer.put(task);
    writer.remember({ requestId: input.requestId, taskId: task.id, outcome: "task" });
    return rowOf(task.id);
  }

  /** Who is about to take a task, or why it cannot take one. */
  function takerCheck(threadId: string): TaskFailure | null {
    if (!threadExists(threadId)) return fail("not_found", "No such thread");
    const held = store.takenBy(threadId);
    if (held !== undefined && held.closed === null) {
      return fail("has_task", `This thread has already taken task ${held.slug}`);
    }
    return null;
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

  /** The task a new thread of `projectId` may take, or why it may not. */
  function takeable(taskId: string, projectId: string | undefined): Task | TaskFailure {
    const task = store.get(taskId);
    if (task === undefined || (projectId !== undefined && task.projectId !== projectId)) {
      return fail("not_found", "No such task in this project");
    }
    return takeRefusal(task) ?? task;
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

  /** `task` waits on `blocker`; both are stored. Fails on a cycle or a foreign project. */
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

  const service: TaskService = {
    store,

    createFromText({ requestId, projectId, text, priority }) {
      const made = { fresh: false };
      const created = store.write((writer): TaskResult => {
        const replay = store.replay(requestId);
        if (replay !== undefined) return rowOf(replay.taskId);
        if (!projectExists(projectId)) return fail("not_found", "No such project");
        made.fresh = true;
        return create(writer, {
          requestId,
          projectId,
          title: placeholderTitle(text) || "Untitled task",
          body: text.trim(),
          kind: "question",
          tags: [],
          priority,
          blockedBy: [],
          filedBy: { kind: "user" },
        });
      });
      if (made.fresh && created.kind === "ok" && nameTask !== undefined) {
        awaitingModel.set(created.task.id, new Set(MODEL_FIELDS));
        nameTask({ taskId: created.task.id, projectId, text });
      }
      return created;
    },

    applyModelFields({ taskId, fields }) {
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
      const parsed = TaskSchema.safeParse({ ...cached, ...changed, updatedAt: now() });
      if (!parsed.success) return "kept";
      store.write((writer) => writer.put(parsed.data));
      return "updated";
    },

    fileTask(input) {
      return store.write((writer): FileTaskOutcome => {
        const replay = store.replay(input.requestId);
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
        const refused = input.take === true ? takerCheck(input.threadId) : null;
        if (refused !== null) return refused;
        const distinct = input.distinct === true && input.reason !== undefined;
        if (!distinct) {
          const matches = findDuplicateTasks(input.title, store.rows(input.projectId));
          // A duplicate takes nothing.
          if (matches.length > 0) return { kind: "duplicate", matches };
        }
        const created = create(writer, {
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
          ...(input.take === true ? { takenBy: input.threadId } : {}),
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
      return store.write((writer): DeleteTaskResult => {
        const replay = store.replay(requestId);
        if (replay?.outcome === "deleted") return { kind: "deleted" };
        const task = writer.current(taskId);
        if (task === undefined) return fail("not_found", "No such task");
        const blocker = deleteBlocker(task);
        if (blocker !== null) return fail("task_referenced", blocker);
        writer.remove(task);
        writer.remember({ requestId, taskId, outcome: "deleted" });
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
      return store.write((writer): UndoFileResult => {
        const replay = store.replay(requestId);
        if (replay?.outcome === "deleted" || replay?.outcome === "dropped") {
          return { kind: "undone", outcome: replay.outcome };
        }
        const task = writer.current(taskId);
        if (task === undefined) return fail("not_found", "No such task");
        if (deleteBlocker(task) === null) {
          writer.remove(task);
          writer.remember({ requestId, taskId, outcome: "deleted" });
          return { kind: "undone", outcome: "deleted" };
        }
        writer.put({ ...task, closed: "dropped", updatedAt: now() });
        writer.remember({ requestId, taskId, outcome: "dropped" });
        return { kind: "undone", outcome: "dropped" };
      });
    },

    linkBySlug({ requestId, projectId, slug, blockedBySlug }) {
      const tasks = store.list(projectId);
      const task = tasks.find((t) => t.slug === slug);
      const blocker = tasks.find((t) => t.slug === blockedBySlug);
      if (task === undefined) return fail("unknown_task", `No task with slug ${slug}`);
      if (blocker === undefined) return fail("unknown_task", `No task with slug ${blockedBySlug}`);
      const result = service.addBlocker({ requestId, taskId: task.id, blockerId: blocker.id });
      if (result.kind === "error") return result;
      const blockerRow = store.row(blocker.id);
      if (blockerRow === undefined) return fail("not_found", "The blocker task is gone");
      return { kind: "ok", task: result.task, blocker: blockerRow };
    },

    finishBySlug({ requestId, projectId, slug, note }) {
      const replay = store.replay(requestId);
      if (replay !== undefined) return rowOf(replay.taskId);
      const task = store.list(projectId).find((one) => one.slug === slug);
      if (task === undefined) return fail("unknown_task", `No task with slug ${slug}`);
      if (task.closed === "done") return { kind: "already_done" };
      if (task.closed !== null) return fail("task_closed", `Task ${slug} is ${task.closed}`);
      return update(requestId, task.id, (current) => ({
        ...current,
        body: `${current.body}${closedFooter(note)}`,
        closed: "done",
      }));
    },

    checkTake({ taskId, projectId }) {
      const task = takeable(taskId, projectId);
      return isFailure(task) ? task : null;
    },

    takeOnCreate({ taskId, projectId, create: createThread }) {
      return store.write((writer) => {
        const task = takeable(taskId, projectId);
        if (isFailure(task)) return task;
        const result = createThread(task, (threadId) => {
          writer.put(takenTask(writer.current(task.id) ?? task, threadId));
        });
        return { kind: "ok", result };
      });
    },

    takeTask({ taskId, threadId }) {
      return store.write((writer) => {
        const task = writer.current(taskId);
        if (task === undefined) return fail("not_found", "No such task");
        if (task.takenBy === threadId) return rowOf(taskId);
        const refused = takeRefusal(task) ?? takerCheck(threadId);
        if (refused !== null) return refused;
        writer.put(takenTask(task, threadId));
        return rowOf(taskId);
      });
    },

    unlinkThread({ taskId }) {
      return store.write((writer) => {
        const task = writer.current(taskId);
        if (task === undefined) return fail("not_found", "No such task");
        if (task.takenBy !== null) writer.put({ ...task, takenBy: null, updatedAt: now() });
        return rowOf(taskId);
      });
    },

    followThread({ threadId, event }) {
      const task = store.takenBy(threadId);
      if (task === undefined) return;
      let next: Task;
      switch (event) {
        case "completed":
          if (task.closed !== null) return;
          next = { ...task, closed: "done" };
          break;
        case "dropped":
          if (task.closed !== null) return;
          next = { ...task, takenBy: null };
          break;
        case "reopened":
          if (task.closed === null) return;
          next = { ...task, closed: null };
          break;
        default: {
          const exhaustive: never = event;
          return exhaustive;
        }
      }
      store.write((writer) => writer.put({ ...next, updatedAt: now() }));
    },

    noteMerged(threadId) {
      store.write((writer) => {
        for (const task of store.allTakenBy(threadId)) {
          const note = task.body.lastIndexOf(CLOSED_BY_AGENT);
          if (task.closed !== "done" || note === -1) continue;
          if (task.body.includes(MERGED_FOOTER, note)) continue;
          const body = `${task.body}${MERGED_FOOTER}`;
          // `updatedAt` stays: which task a thread worked on last does not change with the merge.
          if (body.length <= MAX_TASK_BODY_LENGTH) writer.put({ ...task, body });
        }
      });
    },

    search({ projectId, query, kind, state, limit = DEFAULT_SEARCH_LIMIT }) {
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
        .slice(0, limit);
    },

    updateTaken({ requestId, threadId, edit }) {
      const replay: TaskReplay | undefined = store.replay(requestId);
      if (replay !== undefined) return rowOf(replay.taskId);
      const task = store.takenBy(threadId);
      if (task === undefined) return fail("no_taken_task", "This thread has not taken a task");
      return service.patch({ requestId, taskId: task.id, edit });
    },
  };
  return service;
}
