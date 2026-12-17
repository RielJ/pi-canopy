import type { ApiError } from "@pi-canopy/shared/errors";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Logger } from "pino";
import type { z } from "zod";

export type ApiErrorCode = ApiError["error"]["code"];
export type ApiErrorDetails = NonNullable<ApiError["error"]["details"]>;
export type LiveThreadRef = NonNullable<ApiError["error"]["liveThreads"]>[number];

export function apiErrorResponse({
  status,
  code,
  message,
  details,
  outputTail,
  liveThreads,
}: {
  status: ContentfulStatusCode;
  code: ApiErrorCode;
  message: string;
  details?: ApiErrorDetails;
  /** `install_failed` only: the last lines of install output. */
  outputTail?: readonly string[];
  /** `project_busy` and `tree_busy` only: the threads that block the request. */
  liveThreads?: readonly LiveThreadRef[];
}): Response {
  const error = {
    code,
    message,
    ...(details === undefined ? {} : { details }),
    ...(liveThreads === undefined ? {} : { liveThreads: [...liveThreads] }),
    ...(outputTail === undefined ? {} : { outputTail: [...outputTail] }),
  };
  return Response.json({ error } satisfies ApiError, { status });
}

/**
 * A handler's typed failure: thrown from a route handler, answered by {@link handleApiError} with
 * this status, code and message. Unlike an `HTTPException` it keeps its `code` and `details`.
 */
export class ApiRouteError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ApiErrorCode;
  readonly details: ApiErrorDetails | undefined;
  readonly outputTail: readonly string[] | undefined;
  readonly liveThreads: readonly LiveThreadRef[] | undefined;

  constructor({
    status,
    code,
    message,
    details,
    outputTail,
    liveThreads,
  }: {
    status: ContentfulStatusCode;
    code: ApiErrorCode;
    message: string;
    details?: ApiErrorDetails;
    outputTail?: readonly string[];
    liveThreads?: readonly LiveThreadRef[];
  }) {
    super(message);
    this.name = "ApiRouteError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.outputTail = outputTail;
    this.liveThreads = liveThreads;
  }
}

/** 501 `not_built`: the route is in the contract but no handler exists yet. */
export function notBuilt({ route }: { route: string }): Response {
  return apiErrorResponse({
    status: 501,
    code: "not_built",
    message: `${route} is not built yet`,
  });
}

/** 409 `unsupported`: the tree's harness lacks `capability` (HP-4: never a 404). */
export function unsupported(error: {
  capability: NonNullable<ApiErrorDetails["capability"]>;
  message: string;
}): ApiRouteError {
  return new ApiRouteError({
    status: 409,
    code: "unsupported",
    message: error.message,
    details: { capability: error.capability },
  });
}

/**
 * A request that failed its zod schema: 400 `bad_request` naming the first issue as
 * `<path>: <message>`, or just `<message>` when the issue is at the root.
 */
export function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

function codeFor(status: number): ApiErrorCode {
  if (status === 401) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status >= 500) return "internal";
  return "bad_request";
}

/**
 * Hono `onError`: an `ApiRouteError` answers as it says; an `HTTPException` keeps its status and
 * message; anything else is a 500 with a fixed message, and the error is logged server-side only.
 */
export function handleApiError({ log }: { log: Logger }) {
  return (error: Error, c: Context): Response => {
    if (error instanceof ApiRouteError) {
      return apiErrorResponse({
        status: error.status,
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
        ...(error.outputTail === undefined ? {} : { outputTail: error.outputTail }),
        ...(error.liveThreads === undefined ? {} : { liveThreads: error.liveThreads }),
      });
    }
    if (error instanceof HTTPException && error.status < 500) {
      return apiErrorResponse({
        status: error.status,
        code: codeFor(error.status),
        message: error.message || "Request failed",
      });
    }
    log.error({ err: error, method: c.req.method, path: c.req.path }, "request failed");
    return apiErrorResponse({ status: 500, code: "internal", message: "Internal server error" });
  };
}
