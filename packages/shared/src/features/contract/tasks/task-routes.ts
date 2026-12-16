// CP3b-2: move schema into the contract
import {
  AckResponseSchema,
  AddTaskBlockerRequestSchema,
  CloseTaskRequestSchema,
  CreateTaskRequestSchema,
  ListTasksResponseSchema,
  PatchTaskRequestSchema,
  ProjectParamsSchema,
  TaskBlockerParamsSchema,
  TaskMutationRequestSchema,
  TaskParamsSchema,
  TaskResponseSchema,
  UndoFileTaskResponseSchema,
} from "../../api/endpoints";
import type { ContractRoute } from "../route";

/** A project's task list: create, edit, close, block and undo a filed task. */
export const taskRoutes = {
  listTasks: {
    method: "GET",
    path: "/projects/:id/tasks",
    params: ProjectParamsSchema,
    response: ListTasksResponseSchema,
  },
  createTask: {
    method: "POST",
    path: "/projects/:id/tasks",
    params: ProjectParamsSchema,
    body: CreateTaskRequestSchema,
    response: TaskResponseSchema,
  },
  getTask: {
    method: "GET",
    path: "/tasks/:id",
    params: TaskParamsSchema,
    response: TaskResponseSchema,
  },
  patchTask: {
    method: "PATCH",
    path: "/tasks/:id",
    params: TaskParamsSchema,
    body: PatchTaskRequestSchema,
    response: TaskResponseSchema,
  },
  closeTask: {
    method: "POST",
    path: "/tasks/:id/close",
    params: TaskParamsSchema,
    body: CloseTaskRequestSchema,
    response: TaskResponseSchema,
  },
  reopenTask: {
    method: "POST",
    path: "/tasks/:id/reopen",
    params: TaskParamsSchema,
    body: TaskMutationRequestSchema,
    response: TaskResponseSchema,
  },
  deleteTask: {
    method: "DELETE",
    path: "/tasks/:id",
    params: TaskParamsSchema,
    body: TaskMutationRequestSchema,
    response: AckResponseSchema,
  },
  addTaskBlocker: {
    method: "POST",
    path: "/tasks/:id/blockers",
    params: TaskParamsSchema,
    body: AddTaskBlockerRequestSchema,
    response: TaskResponseSchema,
  },
  removeTaskBlocker: {
    method: "DELETE",
    path: "/tasks/:id/blockers/:blockerId",
    params: TaskBlockerParamsSchema,
    body: TaskMutationRequestSchema,
    response: TaskResponseSchema,
  },
  undoFileTask: {
    method: "POST",
    path: "/tasks/:id/undo-file",
    params: TaskParamsSchema,
    body: TaskMutationRequestSchema,
    response: UndoFileTaskResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
