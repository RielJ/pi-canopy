/**
 * The `tasks` sync topic (tracker spec FR-R11): one `tasks.patch` with `reset: true` and every task
 * of the project, then patches with the rows that differ from what this subscriber has (changed
 * tasks, rows whose derived `state` or `unblocks` changed because another task did) and the ids of
 * deleted tasks. Changes of one tick are sent as one patch.
 */
import type { TasksTopic } from "@pi-canopy/shared/sync/sync";
import type { TopicRegistry } from "@/features/sync/topics";
import type { TaskStore } from "./task-store";

export function registerTasksTopic({
  topics,
  store,
}: {
  readonly topics: TopicRegistry;
  readonly store: TaskStore;
}): void {
  topics.register("tasks", {
    subscribe(params: TasksTopic, send) {
      const { projectId } = params;
      /** The JSON of each row last sent, by task id. */
      const sent = new Map<string, string>();
      let closed = false;
      let flush: NodeJS.Immediate | undefined;

      const patch = (reset: boolean): void => {
        const rows = store.rows(projectId);
        const upsert = rows.filter((row) => {
          const json = JSON.stringify(row);
          if (sent.get(row.id) === json) return false;
          sent.set(row.id, json);
          return true;
        });
        const present = new Set(rows.map((row) => row.id));
        const removeIds = [...sent.keys()].filter((id) => !present.has(id));
        for (const id of removeIds) sent.delete(id);
        if (!reset && upsert.length === 0 && removeIds.length === 0) return;
        send({ type: "tasks.patch", projectId, reset, upsert, removeIds });
      };

      patch(true);
      const unsubscribe = store.subscribe((changed) => {
        if (changed !== projectId || closed || flush !== undefined) return;
        flush = setImmediate(() => {
          flush = undefined;
          if (!closed) patch(false);
        });
      });
      return () => {
        closed = true;
        unsubscribe();
        if (flush !== undefined) clearImmediate(flush);
      };
    },
  });
}
