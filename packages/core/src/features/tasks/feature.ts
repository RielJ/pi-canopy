/**
 * The tasks feature (tracker spec FR-T1–T8, FR-R*): the task routes, the `tasks` sync topic and
 * the task service other features use (`file_task`, a thread taking a task, a thread going Done).
 * List it after the settings feature and before the trees feature: the trees call the service as
 * soon as they start.
 */
import type { HarnessId } from "@pi-canopy/shared/harness";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { ApiRouteError } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { SettingsFeature } from "@/features/settings/feature";
import type { TopicRegistry } from "@/features/sync/topics";
import type { TreesFeature } from "@/features/trees/feature";
import { createTaskNamer, type NameTask } from "./task-fields";
import { failureError } from "./task-errors";
import { createTaskService, type TaskService } from "./task-service";
import { createTaskStore } from "./task-store";
import { registerTasksTopic } from "./tasks-topic";

export type TasksFeature = ServerFeature & {
  /** Throws before `routes` has run. */
  service(): TaskService;
};

export function createTasksFeature({
  settings: settingsFeature,
  trees,
  registry,
  harness,
  topics,
}: {
  settings: Pick<SettingsFeature, "settings">;
  trees: Pick<TreesFeature, "parts">;
  registry: HarnessRegistry;
  /** The harness whose small model writes the fields of a task filed from text (FR-R10). */
  harness: HarnessId;
  /** The sync socket's topics; the feature registers `tasks`. Absent: no live sync. */
  topics?: TopicRegistry;
}): TasksFeature {
  let wired: TaskService | undefined;
  const closing = new AbortController();
  return {
    name: "tasks",
    service() {
      if (wired === undefined) throw new Error("the tasks feature has not registered its routes");
      return wired;
    },
    routes({ api, store, log }) {
      const settings = settingsFeature.settings();
      const tasksStore = createTaskStore({ store });
      const nameTask: NameTask = createTaskNamer({
        oneShot: async (request) => {
          const found = registry.get(harness);
          if (!found.ok) return { ok: false, error: { reason: "failed", message: "no harness" } };
          return found.value.oneShot(request);
        },
        apply: (input) => service.applyModelFields(input),
        log,
        signal: closing.signal,
      });
      const service = createTaskService({
        store: tasksStore,
        projectExists: (projectId) => {
          const project = settings.getProject(projectId);
          return project !== undefined && project.removedAt === undefined;
        },
        threadExists: (threadId) => trees.parts().records.getThread(threadId) !== undefined,
        nameTask,
      });
      wired = service;
      if (topics !== undefined) registerTasksTopic({ topics, store: tasksStore });

      const liveProject = (id: string): void => {
        const project = settings.getProject(id);
        if (project === undefined || project.removedAt !== undefined) {
          throw new ApiRouteError({ status: 404, code: "not_found", message: "No such project" });
        }
      };
      const taskOf = (result: ReturnType<TaskService["patch"]>) => {
        if (result.kind === "error") throw failureError(result);
        return { task: result.task };
      };

      registerRoute(api, contractRoutes.listTasks, ({ params }) => {
        liveProject(params.id);
        return { tasks: tasksStore.rows(params.id) };
      });
      registerRoute(api, contractRoutes.createTask, ({ params, body }) => {
        const { requestId, text, priority } = body;
        return taskOf(service.createFromText({ requestId, projectId: params.id, text, priority }));
      });
      registerRoute(api, contractRoutes.getTask, ({ params }) => {
        const row = tasksStore.row(params.id);
        if (row === undefined) {
          throw new ApiRouteError({ status: 404, code: "not_found", message: "No such task" });
        }
        return { task: row };
      });
      registerRoute(api, contractRoutes.patchTask, ({ params, body }) =>
        taskOf(service.patch({ requestId: body.requestId, taskId: params.id, edit: body.edit })),
      );
      registerRoute(api, contractRoutes.closeTask, ({ params, body }) =>
        taskOf(
          service.close({ requestId: body.requestId, taskId: params.id, closed: body.closed }),
        ),
      );
      registerRoute(api, contractRoutes.reopenTask, ({ params, body }) =>
        taskOf(service.reopen({ requestId: body.requestId, taskId: params.id })),
      );
      registerRoute(api, contractRoutes.linkTask, ({ params, body }) => {
        const { records } = trees.parts();
        const treeId = records.getThread(body.threadId)?.treeId;
        const projectId = treeId === undefined ? undefined : records.getTree(treeId)?.projectId;
        if (tasksStore.get(params.id)?.projectId !== projectId) {
          const message = "No such task in this session's project";
          throw new ApiRouteError({ status: 404, code: "not_found", message });
        }
        return taskOf(service.takeTask({ taskId: params.id, threadId: body.threadId }));
      });
      registerRoute(api, contractRoutes.unlinkTask, ({ params }) =>
        taskOf(service.unlinkThread({ taskId: params.id })),
      );
      registerRoute(api, contractRoutes.deleteTask, ({ params, body }) => {
        const result = service.remove({ requestId: body.requestId, taskId: params.id });
        if (result.kind === "error") throw failureError(result);
        return { ok: true as const };
      });
      registerRoute(api, contractRoutes.addTaskBlocker, ({ params, body }) =>
        taskOf(
          service.addBlocker({
            requestId: body.requestId,
            taskId: params.id,
            blockerId: body.blockerId,
          }),
        ),
      );
      registerRoute(api, contractRoutes.removeTaskBlocker, ({ params, body }) =>
        taskOf(
          service.removeBlocker({
            requestId: body.requestId,
            taskId: params.id,
            blockerId: params.blockerId,
          }),
        ),
      );
      registerRoute(api, contractRoutes.undoFileTask, ({ params, body }) => {
        const result = service.undoFile({ requestId: body.requestId, taskId: params.id });
        if (result.kind === "error") throw failureError(result);
        return { outcome: result.outcome };
      });
    },
    close() {
      closing.abort();
    },
  };
}
