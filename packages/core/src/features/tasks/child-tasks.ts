/** The tasks a lead names for the nodes and sessions it starts, by slug. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { TaskSlug } from "@pi-canopy/shared/tasks/task";
import { taskCaller, type TaskToolDeps } from "./task-caller";

type Planned = { readonly title: string; readonly task?: TaskSlug | undefined };

export interface ChildTasks {
  /** Why these cannot start on their tasks; undefined when they can. */
  refusal(leadId: ThreadId, planned: readonly Planned[]): string | undefined;
  /**
   * Links the task to the started thread. The text says why not: someone can take the task while the
   * user reviews the plan, and the work starts all the same.
   */
  take(threadId: ThreadId, slug: TaskSlug): string | undefined;
}

export function createChildTasks(deps: TaskToolDeps): ChildTasks {
  return {
    refusal(leadId, planned) {
      const named = planned.flatMap(({ title, task }) =>
        task === undefined ? [] : [{ title, task }],
      );
      if (named.length === 0) return undefined;
      const caller = taskCaller(deps, leadId);
      if (!caller.ok) return caller.refused.result.text;
      const { service, projectId } = caller;
      const seen = new Set<TaskSlug>();
      for (const { title, task: slug } of named) {
        if (seen.has(slug)) return `Only one of them can take the task ${slug}.`;
        seen.add(slug);
        const task = service.store.list(projectId).find((one) => one.slug === slug);
        if (task === undefined) return `"${title}": there is no task with slug ${slug}.`;
        // Its own task: the lead hands it on.
        if (task.takenBy === leadId && task.closed === null) continue;
        const refused = service.checkTake({ taskId: task.id, projectId });
        if (refused !== null) return `"${title}": ${refused.message}.`;
      }
      return undefined;
    },

    take(threadId, slug) {
      const caller = taskCaller(deps, threadId);
      if (!caller.ok) return caller.refused.result.text;
      const { service, projectId } = caller;
      const task = service.store.list(projectId).find((one) => one.slug === slug);
      if (task === undefined) return `there is no task ${slug}`;
      const parentId = deps.records.getThread(threadId)?.parentId;
      const isHandedOn = task.takenBy !== null && task.takenBy === parentId;
      if (isHandedOn && task.closed === null) service.unlinkThread({ taskId: task.id });
      const taken = service.takeTask({ taskId: task.id, threadId });
      return taken.kind === "error" ? taken.message : undefined;
    },
  };
}
