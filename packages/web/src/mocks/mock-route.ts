import {
  ApiErrorSchema,
  apiRoutes,
  type ApiError,
  type ApiRoute,
  type ApiRouteName,
} from "@pi-canopy/shared/api/endpoints";
import { API_BASE } from "@/lib/api/client";
import { HttpHandler, HttpResponse } from "msw";
import { z } from "zod";

/**
 * The mock's adapter for the route contract: every msw handler for an `apiRoutes` entry is built
 * here, so its method, path and schemas come from the same table the server and the typed client
 * read. A renamed route fails to compile in the mock; a response the schema rejects throws.
 */

type Routes = typeof apiRoutes;

/** The parsed (output) value of one schema on a route, or `undefined` when the route has none. */
type RoutePart<R, K extends "params" | "query" | "body"> = R extends {
  [P in K]: infer S extends z.ZodType;
}
  ? z.output<S>
  : undefined;

/** What a {@link mockRoute} resolver receives: the request's parts, parsed with the route's schemas. */
export interface MockRouteRequest<N extends ApiRouteName> {
  params: RoutePart<Routes[N], "params">;
  query: RoutePart<Routes[N], "query">;
  body: RoutePart<Routes[N], "body">;
  request: Request;
}

/** An error body built by {@link mockError}. */
export type MockErrorResponse = HttpResponse<ApiError>;

/** A resolver answers with the route's response body (parsed before sending) or a {@link mockError}. */
export type MockRouteReply<N extends ApiRouteName> =
  | z.input<Routes[N]["response"]>
  | MockErrorResponse;

export type MockRouteResolver<N extends ApiRouteName> = (
  input: MockRouteRequest<N>,
) => MockRouteReply<N> | Promise<MockRouteReply<N>>;

export interface MockRouteOptions {
  /** Status of a successful reply. Default 200; routes that create something answer 201. */
  status?: 200 | 201;
}

/** HTTP statuses the server answers an `ApiError` with. */
export type MockErrorStatus = 400 | 401 | 403 | 404 | 409 | 500;

interface LooseRequest {
  params: unknown;
  query: unknown;
  body: unknown;
  request: Request;
}

/** Handlers built by {@link mockRoute}; the contract test checks no route is registered by hand. */
const routeHandlers = new WeakSet<HttpHandler>();

/** True when `handler` was built by {@link mockRoute}. */
export function isMockRouteHandler(handler: unknown): boolean {
  return handler instanceof HttpHandler && routeHandlers.has(handler);
}

/** The msw path of a route: `API_BASE` plus the route's path. */
export function mockRoutePath(route: ApiRoute): string {
  return `${API_BASE}${route.path}`;
}

/**
 * Every `ApiError` body the mock sends. The body is parsed with `ApiErrorSchema`, so an extra the
 * server does not send (F55's `details.files` on a refused merge) must exist in the shared schema.
 */
export function mockError({
  status,
  ...error
}: ApiError["error"] & { status: MockErrorStatus }): MockErrorResponse {
  return HttpResponse.json(ApiErrorSchema.parse({ error }), { status });
}

/**
 * An msw handler for the route `name`. Method and path come from `apiRoutes[name]`. Params, query
 * and body are parsed with the route's schemas; a request they reject gets a 400 `bad_request`,
 * as the server answers. The resolver's reply is parsed with `route.response` before it is sent;
 * a reply that does not match throws (msw turns it into a 500, and the test fails).
 */
export function mockRoute<N extends ApiRouteName>(
  name: N,
  resolver: MockRouteResolver<N>,
  options?: MockRouteOptions,
): HttpHandler;
export function mockRoute(
  name: ApiRouteName,
  resolver: (input: LooseRequest) => unknown,
  options: MockRouteOptions = {},
): HttpHandler {
  const route: ApiRoute = apiRoutes[name];
  const handler = new HttpHandler(
    route.method,
    mockRoutePath(route),
    async ({ request, params: rawParams }) => {
      const params = parsePart(route.params, rawParams);
      if (!params.success) return badRequest(params.error);
      const query = parsePart(
        route.method === "GET" ? route.query : undefined,
        Object.fromEntries(new URL(request.url).searchParams),
      );
      if (!query.success) return badRequest(query.error);
      const body = route.method === "GET" ? undefined : await readJson(request);
      const parsedBody = parsePart(route.method === "GET" ? undefined : route.body, body);
      if (!parsedBody.success) return badRequest(parsedBody.error);

      const reply = await resolver({
        params: params.data,
        query: query.data,
        body: parsedBody.data,
        request,
      });
      if (reply instanceof Response) {
        if (reply.ok) throw new Error(`mock ${name}: send a 2xx reply as a body, not a Response`);
        return reply;
      }
      const response = route.response.safeParse(reply);
      if (!response.success) {
        throw new Error(
          `mock ${name}: the reply does not match its response schema\n${z.prettifyError(response.error)}`,
        );
      }
      return Response.json(response.data, { status: options.status ?? 200 });
    },
  );
  routeHandlers.add(handler);
  return handler;
}

type PartResult = { success: true; data: unknown } | { success: false; error: z.ZodError };

function parsePart(schema: z.ZodType | undefined, value: unknown): PartResult {
  if (schema === undefined) return { success: true, data: undefined };
  return schema.safeParse(value);
}

/** The request's JSON body; `undefined` for an empty or malformed body, which the schema rejects. */
async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function badRequest(error: z.ZodError): MockErrorResponse {
  return mockError({ status: 400, code: "bad_request", message: error.message });
}
