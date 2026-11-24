import type { ApiError, ApiErrorDetails } from "@pi-canopy/shared/api/endpoints";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Logger } from "pino";

export type ApiErrorCode = ApiError["error"]["code"];

export function apiErrorResponse({
  status,
  code,
  message,
  details,
}: {
  status: ContentfulStatusCode;
  code: ApiErrorCode;
  message: string;
  details?: ApiErrorDetails;
}): Response {
  const error = { code, message, ...(details === undefined ? {} : { details }) };
  return Response.json({ error } satisfies ApiError, { status });
}

function codeFor(status: number): ApiErrorCode {
  if (status === 401) return "unauthorized";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status >= 500) return "internal";
  return "bad_request";
}

/**
 * Hono `onError`: an `HTTPException` keeps its status and message; anything else is a 500 with a
 * fixed message, and the error is logged server-side only.
 */
export function handleApiError({ log }: { log: Logger }) {
  return (error: Error, c: Context): Response => {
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
