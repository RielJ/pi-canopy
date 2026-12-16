import { ApiErrorSchema } from "@pi-canopy/shared/contract/errors";
import type { z } from "zod";
import { ApiRequestError } from "./errors";

export interface RequestJsonOptions<S extends z.ZodType> {
  /** Same-origin path, for example `/api/threads`. */
  url: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Serialized as JSON when set. */
  body?: unknown;
  /** Validates the 2xx response body. */
  schema: S;
  signal?: AbortSignal;
}

/**
 * Same-origin JSON fetch. The session is an httpOnly cookie (spec §8), so the request carries
 * `credentials: "same-origin"` and no Authorization header. Every outcome other than a 2xx body
 * that matches `schema` throws an `ApiRequestError`.
 */
export async function requestJson<S extends z.ZodType>({
  url,
  method,
  body,
  schema,
  signal,
}: RequestJsonOptions<S>): Promise<z.output<S>> {
  const headers = new Headers({ Accept: "application/json" });
  if (body !== undefined) headers.set("Content-Type", "application/json");

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      signal,
    });
  } catch (error) {
    // Let React Query see its own cancellation.
    if (signal?.aborted) throw error;
    throw new ApiRequestError({
      kind: "network",
      message: error instanceof Error ? error.message : "Network error",
    });
  }

  const json = await readJson(response);

  if (!response.ok) {
    const apiError = ApiErrorSchema.safeParse(json);
    throw new ApiRequestError(
      apiError.success
        ? {
            kind: "api",
            status: response.status,
            code: apiError.data.error.code,
            message: apiError.data.error.message,
            liveThreads: apiError.data.error.liveThreads,
            details: apiError.data.error.details,
            outputTail: apiError.data.error.outputTail,
          }
        : { kind: "http", status: response.status, message: response.statusText },
    );
  }

  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new ApiRequestError({
      kind: "invalid_response",
      status: response.status,
      message: `Unexpected response from ${method} ${url}: ${parsed.error.message}`,
    });
  }
  return parsed.data;
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
