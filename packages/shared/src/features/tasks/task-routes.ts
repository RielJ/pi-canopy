import {
  AckResponseSchema,
  type ContractRoute,
  ProjectParamsSchema,
  RequestOnlySchema as TaskMutationRequestSchema,
} from "../route";
import {
  AddTaskBlockerRequestSchema,
  CloseTaskRequestSchema,
  CreateTaskRequestSchema,
  LinkTaskRequestSchema,
  ListTasksResponseSchema,
  PatchTaskRequestSchema,
  TaskBlockerParamsSchema,
  TaskParamsSchema,
  TaskResponseSchema,
  UndoFileTaskResponseSchema,
} from "./task-requests";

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
  linkTask: {
    method: "POST",
    path: "/tasks/:id/link",
    params: TaskParamsSchema,
    body: LinkTaskRequestSchema,
    response: TaskResponseSchema,
  },
  unlinkTask: {
    method: "POST",
    path: "/tasks/:id/unlink",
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
