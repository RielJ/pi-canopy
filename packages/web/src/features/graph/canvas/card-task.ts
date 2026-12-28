import { useThreadTasks } from "@/features/tasks/thread-tasks";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { createContext, use, useEffect, useState } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import { useShallow } from "zustand/react/shallow";

/** What a card shows of the first task its thread has taken (tracker FR-G2), and `others`. */
export type CardTask = Pick<TaskRow, "kind" | "unblocks"> & {
  /** How many more tasks the thread has taken. */
  readonly others: number;
};

/** Each thread's task by thread id. A store, so a card re-renders only when its task changes. */
export type CardTasks = StoreApi<ReadonlyMap<string, CardTask>>;

export const CardTasksContext = createContext<CardTasks | null>(null);

const NO_TASKS: CardTasks = createStore<ReadonlyMap<string, CardTask>>()(() => new Map());

/**
 * The graph page's card tasks: the project's live task list (`useThreadTasks`, kept fresh by the
 * `tasks` topic) as a store for `CardTasksContext`.
 */
export function useCardTasks(projectId: string): CardTasks {
  const tasks = useThreadTasks(projectId);
  const [store] = useState(() => createStore<ReadonlyMap<string, CardTask>>()(() => new Map()));
  useEffect(() => {
    store.setState(
      new Map(
        [...tasks].map(([id, [{ kind, unblocks }, ...others]]) => [
          id,
          { kind, unblocks, others: others.length },
        ]),
      ),
      true,
    );
  }, [store, tasks]);
  return store;
}

/**
 * The task of thread `threadId`, or undefined when there is none: no task, the list is loading, or
 * no `CardTasksContext` is above (a canvas on its own).
 */
export function useCardTask(threadId: string): CardTask | undefined {
  const store = use(CardTasksContext) ?? NO_TASKS;
  return useStore(
    store,
    useShallow((tasks) => tasks.get(threadId)),
  );
}
