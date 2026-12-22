/** A task write's failure as the HTTP error a route answers with. */
import { ApiRouteError } from "@/app/errors";
import type { TaskErrorCode, TaskFailure } from "./task-service";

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
} as const satisfies Record<TaskErrorCode, number>;

/** A failure code as its HTTP error code. Tool-only codes have no HTTP name. */
function httpCode(
  code: TaskErrorCode,
): "bad_request" | "not_found" | "conflict" | "cycle" | "task_taken" | "task_referenced" {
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

/** The thrown form of a service failure, answered by `handleApiError`. */
export function failureError(failure: TaskFailure): ApiRouteError {
  return new ApiRouteError({
    status: STATUS[failure.code],
    code: httpCode(failure.code),
    message: failure.message,
  });
}
