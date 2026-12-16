/**
 * Runs tasks one at a time per key, in the order they arrive; tasks under different keys run in
 * parallel. A key's queue is dropped once it drains.
 */
import PQueue from "p-queue";

export type KeyedLock = <T>(key: string, task: () => Promise<T>) => Promise<T>;

export function createKeyedLock(): KeyedLock {
  const queues = new Map<string, PQueue>();
  return async (key, task) => {
    const queue = queues.get(key) ?? new PQueue({ concurrency: 1 });
    queues.set(key, queue);
    try {
      return await queue.add(task);
    } finally {
      if (queue.size === 0 && queue.pending === 0) queues.delete(key);
    }
  };
}
