import { apiRoutes, type ApiRoute, type ApiRouteName } from "@pi-canopy/shared/api/endpoints";
import type { z } from "zod";
import { ApiRequestError } from "./errors";
import { requestJson } from "./request-json";

/** Every HTTP endpoint lives under `/api` (spec §5.4). */
export const API_BASE = "/api";

type Routes = typeof apiRoutes;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type ParamsOption<R> = R extends { params: infer S extends z.ZodType }
  ? { params: z.input<S> }
  : { params?: undefined };

type QueryOption<R> = R extends { query: infer S extends z.ZodType }
  ? { query?: z.input<S> }
  : { query?: undefined };

/**
 * Mutations take their body without `requestId`; the client adds one. Pass `requestId` only to
 * retry the same user action with the same idempotency key (spec §5.4).
 */
type BodyOption<R> = R extends { body: infer S extends z.ZodType }
  ? { body: DistributiveOmit<z.input<S>, "requestId">; requestId?: string }
  : { body?: undefined; requestId?: undefined };

export type ApiRequestOptions<N extends ApiRouteName> = ParamsOption<Routes[N]> &
  QueryOption<Routes[N]> &
  BodyOption<Routes[N]> & { signal?: AbortSignal };

export type ApiResponse<N extends ApiRouteName> = z.output<Routes[N]["response"]>;

interface LooseOptions {
  params?: unknown;
  query?: unknown;
  body?: unknown;
  requestId?: string;
  signal?: AbortSignal;
}

/**
 * Typed fetch over the shared `apiRoutes` table. Validates params, query, and body with the
 * route's schemas before sending, and the response after. Throws `ApiRequestError`.
 */
export function apiRequest<N extends ApiRouteName>(
  name: N,
  options: ApiRequestOptions<N>,
): Promise<ApiResponse<N>>;
export async function apiRequest(name: ApiRouteName, options: LooseOptions): Promise<unknown> {
  const route: ApiRoute = apiRoutes[name];
  const url = `${API_BASE}${buildPath(route, options.params)}${buildQuery(route, options.query)}`;

  if (route.method === "GET") {
    return requestJson({
      url,
      method: route.method,
      schema: route.response,
      signal: options.signal,
    });
  }

  const body = route.body.safeParse({
    ...toRecord(options.body),
    requestId: options.requestId ?? crypto.randomUUID(),
  });
  if (!body.success) throw invalidRequest(name, body.error);
  return requestJson({
    url,
    method: route.method,
    body: body.data,
    schema: route.response,
    signal: options.signal,
  });
}

function buildPath(route: ApiRoute, params: unknown): string {
  if (!route.params) return route.path;
  const parsed = route.params.safeParse(params);
  if (!parsed.success) throw invalidRequest(route.path, parsed.error);
  const values = toRecord(parsed.data);
  return route.path.replace(/:(\w+)/g, (_match, key: string) => {
    const value = values[key];
    // A numeric id (`:cardId`) parses to a number; it goes in the path as its decimal form.
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (typeof value !== "string") throw invalidRequest(route.path, `missing :${key}`);
    return encodeURIComponent(value);
  });
}

/** Query strings carry the schema's input form (for example `archived: "true"`). */
function buildQuery(route: ApiRoute, query: unknown): string {
  if (route.method !== "GET" || !route.query || query === undefined) return "";
  const parsed = route.query.safeParse(query);
  if (!parsed.success) throw invalidRequest(route.path, parsed.error);
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(toRecord(query))) {
    if (value !== undefined) search.set(key, String(value));
  }
  const text = search.toString();
  return text.length > 0 ? `?${text}` : "";
}

function toRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? { ...value } : {};
}

function invalidRequest(where: string, detail: z.ZodError | string): ApiRequestError {
  const message = typeof detail === "string" ? detail : detail.message;
  return new ApiRequestError({
    kind: "invalid_request",
    message: `Invalid request for ${where}: ${message}`,
  });
}
