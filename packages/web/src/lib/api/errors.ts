import type { ApiError } from "@pi-canopy/shared/contract/errors";

export type ApiErrorCode = ApiError["error"]["code"];

/** The threads a 409 `project_busy` lists (loop factory FR-P6). */
export type ApiLiveThreads = NonNullable<ApiError["error"]["liveThreads"]>;

/** Structured data a refusal carries, e.g. the files a 409 merge refusal names. */
type ApiErrorDetails = NonNullable<ApiError["error"]["details"]>;

/**
 * Why a request failed. `api` is a typed `ApiError` body from the server; `http` is any other
 * non-2xx response (for example a better-auth error or a proxy page); `network` means no response;
 * `invalid_response` means a 2xx body that does not match the shared schema; `invalid_request`
 * means the client refused to send input that fails the route's schema.
 */
export type ApiFailure =
  | {
      kind: "api";
      status: number;
      code: ApiErrorCode;
      message: string;
      /** `project_busy` only: the threads that block the action. */
      liveThreads?: ApiLiveThreads;
      details?: ApiErrorDetails;
      /** `install_failed` only: the last lines of install output (install spec FR-31). */
      outputTail?: readonly string[];
    }
  | { kind: "http"; status: number; message: string }
  | { kind: "network"; message: string }
  | { kind: "invalid_response"; status: number; message: string }
  | { kind: "invalid_request"; message: string };

export class ApiRequestError extends Error {
  readonly failure: ApiFailure;

  constructor(failure: ApiFailure) {
    super(failure.message);
    this.name = "ApiRequestError";
    this.failure = failure;
  }
}

/** True for a 401 from `/api/*`: the device has no valid session and must pair again. */
export function isUnauthorizedError(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return false;
  const { failure } = error;
  switch (failure.kind) {
    case "api":
    case "http":
      return failure.status === 401;
    case "network":
    case "invalid_response":
    case "invalid_request":
      return false;
    default: {
      const exhaustive: never = failure;
      return exhaustive;
    }
  }
}

/** True for a 4xx response: retrying the same request will not help. */
export function isClientError(error: unknown): boolean {
  if (!(error instanceof ApiRequestError)) return false;
  const { failure } = error;
  if (failure.kind === "invalid_request") return true;
  return (failure.kind === "api" || failure.kind === "http") && failure.status < 500;
}

/** The server's `ApiError` code, or null when the failure was not a typed API error. */
export function apiErrorCode(error: unknown): ApiErrorCode | null {
  return error instanceof ApiRequestError && error.failure.kind === "api"
    ? error.failure.code
    : null;
}

/** The install output a 502 `install_failed` carries (FR-31); empty for any other failure. */
export function apiErrorOutputTail(error: unknown): readonly string[] {
  if (!(error instanceof ApiRequestError) || error.failure.kind !== "api") return [];
  return error.failure.outputTail ?? [];
}

/** The live threads of a 409 with `code`, or null for any other failure. */
function liveThreadsOf(error: unknown, code: ApiErrorCode): ApiLiveThreads | null {
  if (!(error instanceof ApiRequestError) || error.failure.kind !== "api") return null;
  if (error.failure.code !== code) return null;
  return error.failure.liveThreads ?? [];
}

/** The live threads of a 409 `project_busy`, or null for any other failure. */
export function busyLiveThreads(error: unknown): ApiLiveThreads | null {
  return liveThreadsOf(error, "project_busy");
}

/**
 * The running or queued threads of a 409 `tree_busy` (`POST /threads/:id/close-tree`), or null for
 * any other failure.
 */
export function treeBusyLiveThreads(error: unknown): ApiLiveThreads | null {
  return liveThreadsOf(error, "tree_busy");
}

/** The files a typed API error names in `details.files` (a refused merge or resolve), else `[]`. */
export function apiErrorFiles(error: unknown): readonly string[] {
  if (!(error instanceof ApiRequestError) || error.failure.kind !== "api") return [];
  return error.failure.details?.files ?? [];
}

/** A message safe to show the user. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiRequestError) {
    const { failure } = error;
    switch (failure.kind) {
      case "api":
        return failure.message;
      case "http":
        return `Request failed (${failure.status}).`;
      case "network":
        return "Can't reach the pi-canopy server. Check that it is running.";
      case "invalid_response":
        return "The server sent a response this app does not understand.";
      case "invalid_request":
        return failure.message;
      default: {
        const exhaustive: never = failure;
        return exhaustive;
      }
    }
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}
