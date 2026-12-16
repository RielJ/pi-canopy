/**
 * The tasks server feature (tracker spec FR-T1–T8, FR-R*): the ten `/tasks` routes, validated with
 * the shared `apiRoutes` schemas. It requires `threads` (a taken task names its thread) and
 * `projects` (tasks belong to a project). The store and service exist from `routes` on.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineExtension } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import {
  type AckResponse,
  apiRoutes,
  type ListTasksResponse,
  type TaskResponse,
  type UndoFileTaskResponse,
} from "@pi-canopy/shared/api/endpoints";
import type { z } from "zod";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { ProjectService } from "@/features/projects/project-service";
import type { ThreadsFeature } from "@/features/threads/feature";
import { late } from "@/lib/late";
import {
  createTaskService,
  type TaskFailure,
  type TaskResult,
  type TaskService,
} from "./task-service";
import type { Models } from "@earendil-works/pi-ai";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import { createTaskNamer, type GenerateTaskFields } from "./task-fields";
import { createTaskStartSection } from "./task-start-section";
import { createTaskStore, type TaskStore } from "./task-store";
import { createTaskTools } from "./task-tools";
import { durablePorts } from "@/features/engine/ports/durable-ports";
import { toDurableTool } from "@/features/engine/tools/to-durable-tool";
import type { CanopyTool } from "@/features/engine/tools/canopy-tool";
import { isPiThreadId } from "@/features/pi-trees/ids";

/** The extension with the agent's task tools (FR-A1–A4), on by default like `canopy-threads`. */
export const TASKS_EXTENSION = "canopy-tasks";

const invalid = (result: { success: boolean; error?: z.core.$ZodError }) =>
  result.success || result.error === undefined ? undefined : badRequest(result.error);

export type TasksFeature = ServerFeature & {
  /** The task service. Throws before `routes` built it. */
  service(): TaskService;
  /** The task store. Throws before `routes` built it. */
  store(): TaskStore;
  /** The agent's task tools, for any engine. */
  tools(): readonly CanopyTool[];
};

const STATUS = {
  bad_request: 400,
  not_found: 404,
  unknown_task: 404,
  conflict: 409,
  cycle: 409,
  task_taken: 409,
  task_referenced: 409,
  no_taken_task: 409,
  has_task: 409,
  task_closed: 409,
} as const satisfies Record<TaskFailure["code"], number>;

/** A failure code as its HTTP error code. */
export function httpCode(
  code: TaskFailure["code"],
): Exclude<TaskFailure["code"], "unknown_task" | "no_taken_task" | "has_task" | "task_closed"> {
  switch (code) {
    case "unknown_task":
      return "not_found";
    case "no_taken_task":
    case "has_task":
    case "task_closed":
      return "conflict";
    default:
      return code;
  }
}

export function failureResponse(failure: TaskFailure): Response {
  return apiErrorResponse({
    status: STATUS[failure.code],
    // Tool-only codes have no HTTP name: no route returns them, but map them to a known one.
    code: httpCode(failure.code),
    message: failure.message,
  });
}

export function createTasksFeature({
  threads,
  projects,
  fieldsGenerator,
  defaultModel,
  piNodeExists,
}: {
  threads: Pick<ThreadsFeature, "projection">;
  /** Whether a pi node with this `pt_` id exists and may take a task. Absent: none may. */
  piNodeExists?: (nodeId: string) => boolean;
  projects: { readonly service: () => Pick<ProjectService, "get" | "ready"> };
  /**
   * FR-R10: the model call that sets title, kind and tags of a task filed from text. Absent (tests
   * on a scripted provider): the placeholders stay.
   */
  fieldsGenerator?: (models: Pick<Models, "getModel" | "completeSimple">) => GenerateTaskFields;
  /** The project's default model, else the global one; absent: the pi CLI default. */
  defaultModel?: (projectId: string) => ModelRef | undefined;
}): TasksFeature {
  const service = late<TaskService>("tasks service");
  const store = late<TaskStore>("tasks store");
  let stopStore: (() => void) | undefined;
  const taskTools = createTaskTools({ service: service.get });

  return {
    name: "tasks",
    requires: ["threads", "projects"],
    service: service.get,
    store: store.get,
    tools: () => taskTools,
    harness: () => ({
      extensions: [
        defineExtension({
          name: TASKS_EXTENSION,
          tools: taskTools.map((tool) =>
            toDurableTool(tool, { ports: () => durablePorts({ projection: threads.projection }) }),
          ),
          sections: [createTaskStartSection()],
        }),
      ],
    }),
    routes({ api, harness, log, models, modelConfig }) {
      const built = createTaskStore({ harness, context: BACKGROUND_CONTEXT, log });
      stopStore = built.stop;
      store.set(built);
      const projection = threads.projection();
      const generate = fieldsGenerator?.(models);
      const fallback = modelConfig.defaultModel;
      const nameTask =
        generate === undefined
          ? undefined
          : createTaskNamer({
              generate,
              model: (projectId) =>
                defaultModel?.(projectId) ??
                (fallback === undefined ? null : { provider: fallback.provider, id: fallback.id }),
              apply: (input) => service.get().applyModelFields(input),
              log,
            });
      const tasks = createTaskService({
        store: built,
        projectExists: (projectId) => {
          const project = projects.service().get(projectId);
          return project !== undefined && project.removedAt === undefined;
        },
        taker: (threadId) => {
          if (isPiThreadId(threadId)) {
            return piNodeExists?.(threadId) === true ? { kind: "node" } : undefined;
          }
          const row = projection.thread(threadId)?.doc;
          return row === undefined || row.deletedAt !== undefined
            ? undefined
            : { kind: "thread", row };
        },
        nameTask,
      });
      service.set(tasks);

      function respond(result: TaskResult): Response {
        if (result.kind === "error") return failureResponse(result);
        return Response.json({ task: result.task } satisfies TaskResponse);
      }

      api.get(
        apiRoutes.listTasks.path,
        zValidator("param", apiRoutes.listTasks.params, invalid),
        async (c) => {
          const { id } = c.req.valid("param");
          await Promise.all([built.ready(), projects.service().ready()]);
          const project = projects.service().get(id);
          if (project === undefined || project.removedAt !== undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such project" });
          }
          return c.json({ tasks: built.rows(id) } satisfies ListTasksResponse);
        },
      );

      api.post(
        apiRoutes.createTask.path,
        zValidator("param", apiRoutes.createTask.params, invalid),
        zValidator("json", apiRoutes.createTask.body, invalid),
        async (c) => {
          const { id } = c.req.valid("param");
          const { requestId, text, priority } = c.req.valid("json");
          await projects.service().ready();
          const result = await tasks.createFromText({ requestId, projectId: id, text, priority });
          if (result.kind === "error") return failureResponse(result);
          return Response.json({ task: result.task } satisfies TaskResponse, { status: 201 });
        },
      );

      api.get(
        apiRoutes.getTask.path,
        zValidator("param", apiRoutes.getTask.params, invalid),
        async (c) => {
          await built.ready();
          const row = built.row(c.req.valid("param").id);
          if (row === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such task" });
          }
          return c.json({ task: row } satisfies TaskResponse);
        },
      );

      api.patch(
        apiRoutes.patchTask.path,
        zValidator("param", apiRoutes.patchTask.params, invalid),
        zValidator("json", apiRoutes.patchTask.body, invalid),
        async (c) => {
          const { requestId, edit } = c.req.valid("json");
          return respond(await tasks.patch({ requestId, taskId: c.req.valid("param").id, edit }));
        },
      );

      api.post(
        apiRoutes.closeTask.path,
        zValidator("param", apiRoutes.closeTask.params, invalid),
        zValidator("json", apiRoutes.closeTask.body, invalid),
        async (c) => {
          const { requestId, closed } = c.req.valid("json");
          return respond(await tasks.close({ requestId, taskId: c.req.valid("param").id, closed }));
        },
      );

      api.post(
        apiRoutes.reopenTask.path,
        zValidator("param", apiRoutes.reopenTask.params, invalid),
        zValidator("json", apiRoutes.reopenTask.body, invalid),
        async (c) => {
          const { requestId } = c.req.valid("json");
          return respond(await tasks.reopen({ requestId, taskId: c.req.valid("param").id }));
        },
      );

      api.delete(
        apiRoutes.deleteTask.path,
        zValidator("param", apiRoutes.deleteTask.params, invalid),
        zValidator("json", apiRoutes.deleteTask.body, invalid),
        async (c) => {
          const { requestId } = c.req.valid("json");
          const result = await tasks.remove({ requestId, taskId: c.req.valid("param").id });
          if (result.kind === "error") return failureResponse(result);
          return c.json({ ok: true } satisfies AckResponse);
        },
      );

      api.post(
        apiRoutes.addTaskBlocker.path,
        zValidator("param", apiRoutes.addTaskBlocker.params, invalid),
        zValidator("json", apiRoutes.addTaskBlocker.body, invalid),
        async (c) => {
          const { requestId, blockerId } = c.req.valid("json");
          const taskId = c.req.valid("param").id;
          return respond(await tasks.addBlocker({ requestId, taskId, blockerId }));
        },
      );

      api.delete(
        apiRoutes.removeTaskBlocker.path,
        zValidator("param", apiRoutes.removeTaskBlocker.params, invalid),
        zValidator("json", apiRoutes.removeTaskBlocker.body, invalid),
        async (c) => {
          const { requestId } = c.req.valid("json");
          const { id, blockerId } = c.req.valid("param");
          return respond(await tasks.removeBlocker({ requestId, taskId: id, blockerId }));
        },
      );

      api.post(
        apiRoutes.undoFileTask.path,
        zValidator("param", apiRoutes.undoFileTask.params, invalid),
        zValidator("json", apiRoutes.undoFileTask.body, invalid),
        async (c) => {
          const { requestId } = c.req.valid("json");
          const result = await tasks.undoFile({ requestId, taskId: c.req.valid("param").id });
          if (result.kind === "error") return failureResponse(result);
          return c.json({ outcome: result.outcome } satisfies UndoFileTaskResponse);
        },
      );
    },
    async close() {
      stopStore?.();
    },
  };
}
