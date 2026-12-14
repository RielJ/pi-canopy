/**
 * The task store (tracker spec FR-T1): reads every task once through `canopy.taskIndex`, keeps
 * them in memory, and writes through Durable. A commit observer keeps the cache current for task
 * writes made outside the store too (a thread's Done or Drop, FR-T4, writes the task in the
 * lifecycle commit). `subscribe` hears the project whose tasks changed.
 */
import type { Context } from "@earendil-works/chord/context";
import type { CommitPublication, Harness, Tx } from "@earendil-works/pi-durable";
import type { Task, TaskRow } from "@pi-canopy/shared/tasks/task";
import { toTaskRows } from "@pi-canopy/shared/tasks/task-graph";
import type { Logger } from "pino";
import {
  indexHasTask,
  MAX_TASK_REPLAYS,
  TaskDocSchema,
  TaskDocs,
  TaskIndex,
  type TaskIndexDoc,
  TaskIndexDocSchema,
  type TaskReplay,
} from "./task-docs";

/** The write surface one store commit gets. Every task change goes through it. */
export type TaskWriter = {
  readonly tx: Tx;
  /**
   * The task as this commit sees it, or undefined when the index does not list it. Change a task
   * from this, not from `store.get`: a commit from outside the store (a thread going Done, a tree
   * closing) can land after the cache was read, and writing the cached task back would undo it.
   */
  current(id: string): Promise<Task | undefined>;
  /** Writes `task`, adding it to its project's list when it is new. */
  put(task: Task): Promise<void>;
  /** Retires `task`'s document and removes it from its project's list. */
  remove(task: Task): Promise<void>;
  /** Records what a write with `replay.requestId` returned. */
  remember(replay: TaskReplay): Promise<void>;
};

export type TaskStore = {
  /** Resolves once every stored task is loaded. */
  ready(): Promise<void>;
  get(id: string): Task | undefined;
  /** The tasks of `projectId`, in creation order. */
  list(projectId: string): readonly Task[];
  /** The tasks of `projectId` as rows, with derived state and unblocks, in creation order. */
  rows(projectId: string): TaskRow[];
  /** One task as a row, derived against its project. */
  row(id: string): TaskRow | undefined;
  /** What an earlier write with `requestId` returned, if the index still remembers it. */
  replay(requestId: string): TaskReplay | undefined;
  /** The task `threadId` has taken, if any. */
  takenBy(threadId: string): Task | undefined;
  /** Runs `run` after every earlier `exclusive` run: a read-check-write never interleaves. */
  exclusive<R>(run: () => Promise<R>): Promise<R>;
  /** One commit through the writer; the cache holds its changes when this resolves. */
  write<R>(run: (writer: TaskWriter) => Promise<R>): Promise<R>;
  /**
   * Task writes inside a commit someone else runs (a root's creating commit, FR-R9). `commit`
   * calls `attach` with its `Tx` to get the writer; the cache holds the changes once `commit`
   * resolves. A `commit` that throws changes nothing.
   */
  writeVia<R>(commit: (attach: (tx: Tx) => Promise<TaskWriter>) => Promise<R>): Promise<R>;
  /** Hears the project id of every changed task. Returns the unsubscribe. */
  subscribe(listener: (projectId: string) => void): () => void;
  /** Detaches the commit observer. */
  stop(): void;
};

const EMPTY_INDEX: TaskIndexDoc = { projects: {}, replays: [] };

export function createTaskStore({
  harness,
  context,
  log,
}: {
  harness: Harness;
  context: Context;
  log: Logger;
}): TaskStore {
  const tasks = new Map<string, Task>();
  let index: TaskIndexDoc = EMPTY_INDEX;
  /** Set once an observed commit (or a store write) replaced the index; boot then keeps it. */
  let indexSeen = false;
  const listeners = new Set<(projectId: string) => void>();
  let loaded: Promise<void> | undefined;

  function notify(projectId: string): void {
    for (const listener of listeners) listener(projectId);
  }

  function applyTask(task: Task): void {
    const before = tasks.get(task.id);
    if (before !== undefined && JSON.stringify(before) === JSON.stringify(task)) return;
    tasks.set(task.id, task);
    notify(task.projectId);
  }

  function dropTask(id: string): void {
    const before = tasks.get(id);
    if (before === undefined) return;
    tasks.delete(id);
    notify(before.projectId);
  }

  function applyIndex(next: TaskIndexDoc): void {
    indexSeen = true;
    const changed = Object.keys({ ...index.projects, ...next.projects }).filter(
      (projectId) =>
        JSON.stringify(index.projects[projectId] ?? []) !==
        JSON.stringify(next.projects[projectId] ?? []),
    );
    index = next;
    for (const projectId of changed) notify(projectId);
  }

  function onCommit(publication: CommitPublication): void {
    for (const change of publication.changes) {
      if (change.type !== "document") continue;
      const kind = change.record.kind;
      if (kind === TaskDocs.definition.kind) {
        const key = change.record.key;
        if (key === undefined) continue;
        if (change.kind === "retire") {
          dropTask(key);
        } else {
          const parsed = TaskDocSchema.safeParse(change.value);
          if (!parsed.success) log.warn({ taskId: key }, "unreadable task document");
          else if (parsed.data.task !== null) applyTask(parsed.data.task);
        }
      } else if (kind === TaskIndex.definition.kind && change.kind === "change") {
        const parsed = TaskIndexDocSchema.safeParse(change.value);
        if (parsed.success) applyIndex(parsed.data);
        else log.warn("unreadable task index");
      }
    }
  }

  const observation = harness.observeCommits({
    advance: onCommit,
    end: (end) => {
      if (end.kind === "listener_error") log.error({ err: end.error }, "task observer ended");
    },
  });

  async function load(): Promise<void> {
    const stored = await harness.snapshot(TaskIndex, context);
    const loadedIndex = stored === undefined ? EMPTY_INDEX : TaskIndexDocSchema.parse(stored);
    // An observed commit landed while the snapshot was read: it is the newer index.
    if (!indexSeen) index = loadedIndex;
    for (const ids of Object.values(index.projects)) {
      for (const id of ids) {
        if (tasks.has(id)) continue;
        const doc = await harness.snapshot(TaskDocs, id, context);
        const task = doc === undefined ? null : TaskDocSchema.parse(doc).task;
        if (task !== null && !tasks.has(id)) tasks.set(id, task);
      }
    }
  }

  function ready(): Promise<void> {
    loaded ??= load();
    return loaded;
  }

  let queue: Promise<unknown> = Promise.resolve();
  function exclusive<R>(run: () => Promise<R>): Promise<R> {
    const next = queue.then(async () => {
      await ready();
      return run();
    });
    queue = next.catch(() => undefined);
    return next;
  }

  async function writeVia<R>(
    commit: (attach: (tx: Tx) => Promise<TaskWriter>) => Promise<R>,
  ): Promise<R> {
    const put = new Map<string, Task>();
    const removed = new Set<string>();
    let nextIndex: TaskIndexDoc | undefined;
    const attach = async (tx: Tx): Promise<TaskWriter> => {
      const draft = await tx.doc(TaskIndex);
      // Copied after each change, inside the commit: the draft is not readable after it.
      const copy = (): void => {
        nextIndex = TaskIndexDocSchema.parse(JSON.parse(JSON.stringify(draft)));
      };
      return {
        tx,
        async current(id) {
          const written = put.get(id);
          if (written !== undefined) return written;
          // `tx.doc` on a family member creates it when absent: read only a listed task.
          if (removed.has(id) || !indexHasTask(draft, id)) return undefined;
          const doc = await tx.doc(TaskDocs, id, null);
          // Copied: the draft is not readable after the commit.
          return TaskDocSchema.parse(JSON.parse(JSON.stringify(doc))).task ?? undefined;
        },
        async put(task) {
          const doc = await tx.doc(TaskDocs, task.id, task);
          doc.task = task;
          const ids = draft.projects[task.projectId];
          if (ids === undefined) draft.projects[task.projectId] = [task.id];
          else if (!ids.includes(task.id)) ids.push(task.id);
          put.set(task.id, task);
          removed.delete(task.id);
          copy();
        },
        async remove(task) {
          await tx.retireDoc(TaskDocs, task.id);
          const ids = draft.projects[task.projectId];
          if (ids !== undefined)
            draft.projects[task.projectId] = ids.filter((id) => id !== task.id);
          put.delete(task.id);
          removed.add(task.id);
          copy();
        },
        async remember(replay) {
          draft.replays.push(replay);
          const extra = draft.replays.length - MAX_TASK_REPLAYS;
          if (extra > 0) draft.replays.splice(0, extra);
          copy();
        },
      };
    };
    const result = await commit(attach);
    if (nextIndex !== undefined) applyIndex(nextIndex);
    for (const task of put.values()) applyTask(task);
    for (const id of removed) dropTask(id);
    return result;
  }

  function write<R>(run: (writer: TaskWriter) => Promise<R>): Promise<R> {
    return writeVia((attach) => harness.commit(async (tx) => run(await attach(tx)), context));
  }

  function list(projectId: string): Task[] {
    return (index.projects[projectId] ?? []).flatMap((id) => {
      const task = tasks.get(id);
      return task === undefined ? [] : [task];
    });
  }

  return {
    ready,
    get: (id) => tasks.get(id),
    list,
    rows: (projectId) => toTaskRows(list(projectId)),
    row(id) {
      const task = tasks.get(id);
      if (task === undefined) return undefined;
      return toTaskRows(list(task.projectId)).find((row) => row.id === id);
    },
    replay: (requestId) => index.replays.find((replay) => replay.requestId === requestId),
    takenBy: (threadId) => [...tasks.values()].find((task) => task.takenBy === threadId),
    exclusive,
    write,
    writeVia,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop: () => observation.detach(),
  };
}
