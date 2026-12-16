import { useTasks } from "@/features/tasks/queries";
import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";
import { createContext, use, useEffect, useState } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";

/** What a card shows of the task its thread has taken (tracker FR-G2). */
export type CardTask = Pick<TaskRow, "kind" | "unblocks">;

/** Each task's card fields by task id. A store, so a card re-renders only when its task changes. */
export type CardTasks = StoreApi<ReadonlyMap<string, CardTask>>;

export const CardTasksContext = createContext<CardTasks | null>(null);

const NO_TASKS: CardTasks = createStore<ReadonlyMap<string, CardTask>>()(() => new Map());

function cardTaskMap(rows: readonly TaskRow[]): ReadonlyMap<string, CardTask> {
  return new Map(rows.map((row) => [row.id, { kind: row.kind, unblocks: row.unblocks }]));
}

/**
 * The graph page's card tasks: the project's live task list (`useTasks`, kept fresh by the
 * `tasks` topic) as a store for `CardTasksContext`.
 */
export function useCardTasks(projectId: string): CardTasks {
  const tasks = useTasks(projectId);
  const [store] = useState(() => createStore<ReadonlyMap<string, CardTask>>()(() => new Map()));
  useEffect(() => {
    store.setState(cardTaskMap(tasks.data ?? []), true);
  }, [store, tasks.data]);
  return store;
}

/**
 * The task `taskId`, or undefined when there is none: no task, the list is loading, the task is
 * gone, or no `CardTasksContext` is above (a canvas on its own).
 */
export function useCardTask(taskId: string | undefined): CardTask | undefined {
  const store = use(CardTasksContext) ?? NO_TASKS;
  return useStore(
    store,
    useShallow((tasks) => (taskId === undefined ? undefined : tasks.get(taskId))),
  );
}
