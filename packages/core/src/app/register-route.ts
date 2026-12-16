/**
 * The one way core registers an HTTP handler: from a route of the shared table, so method, path
 * and schemas come from the contract and cannot drift from the web client.
 */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { ContractRoute } from "@pi-canopy/shared/route";
import type { Context, Env, Hono } from "hono";
import type { z } from "zod";
import { apiErrorResponse, badRequest, notBuilt } from "./errors";

/** What a handler receives: each field is the route's schema output, or `undefined` if it has none. */
export type RouteInput<R extends ContractRoute, E extends Env = Env> = {
  params: R extends { params: infer P extends z.ZodType } ? z.output<P> : undefined;
  query: R extends { query: infer Q extends z.ZodType } ? z.output<Q> : undefined;
  body: R extends { body: infer B extends z.ZodType } ? z.output<B> : undefined;
  /** The Hono context, for the session (`context.var`) and the raw request. */
  context: Context<E>;
};

/** What a handler returns: the JSON the route's `response` schema accepts. */
export type RouteOutput<R extends ContractRoute> = R extends { response: infer S extends z.ZodType }
  ? z.input<S>
  : never;

/** Whether a response is checked against `route.response`: in tests and dev, not in production. */
function verifiesResponses(): boolean {
  return process.env.NODE_ENV !== "production";
}

/** The query string as a record. A repeated key keeps its first value; no contract query repeats one. */
function queryRecord(c: Context): Record<string, string> {
  return c.req.query();
}

async function readJsonBody(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false };
  }
}

/**
 * Registers `handler` on `api` at the route's method and path. Params, query and body are
 * validated with the route's schemas (400 `bad_request` on failure) and reach the handler typed.
 * The handler's return value is the 200 JSON body; in tests and dev it must parse with
 * `route.response`, otherwise the answer is a 500 that names the route. A handler fails a request
 * by throwing an `ApiRouteError`.
 */
export function registerRoute<R extends ContractRoute, E extends Env>(
  api: Hono<E>,
  route: R,
  handler: (input: RouteInput<R, E>) => RouteOutput<R> | Promise<RouteOutput<R>>,
): void;
export function registerRoute(
  api: Hono<Env>,
  route: ContractRoute,
  handler: (input: { params: unknown; query: unknown; body: unknown; context: Context }) => unknown,
): void {
  const name = `${route.method} ${route.path}`;
  api.on(route.method, route.path, async (c) => {
    let params: unknown;
    if (route.params !== undefined) {
      const parsed = route.params.safeParse(c.req.param());
      if (!parsed.success) return badRequest(parsed.error);
      params = parsed.data;
    }

    let query: unknown;
    if ("query" in route && route.query !== undefined) {
      const parsed = route.query.safeParse(queryRecord(c));
      if (!parsed.success) return badRequest(parsed.error);
      query = parsed.data;
    }

    let body: unknown;
    if ("body" in route) {
      const json = await readJsonBody(c);
      if (!json.ok) {
        return apiErrorResponse({
          status: 400,
          code: "bad_request",
          message: "Request body is not valid JSON",
        });
      }
      const parsed = route.body.safeParse(json.value);
      if (!parsed.success) return badRequest(parsed.error);
      body = parsed.data;
    }

    const output = await handler({ params, query, body, context: c });

    if (verifiesResponses()) {
      const checked = route.response.safeParse(output);
      if (!checked.success) {
        const issue = checked.error.issues[0];
        const where =
          issue === undefined ? "" : ` at ${issue.path.join(".") || "(root)"}: ${issue.message}`;
        return apiErrorResponse({
          status: 500,
          code: "internal",
          message: `${name}: the response does not match the contract${where}`,
        });
      }
    }
    return c.json(output);
  });
}

/**
 * Registers every `deferred: true` route of `routes` to answer 501 `not_built` (the conformance
 * bar: a deferred feature answers a typed error, never a 404). Register the built routes first
 * (a built route and its deferred twin on one path would shadow each other), and call this before
 * the `/api` 404 fallback.
 */
export function registerDeferred<E extends Env>(
  api: Hono<E>,
  routes: Readonly<Record<string, ContractRoute>> = contractRoutes,
): void {
  for (const [key, route] of Object.entries(routes)) {
    if (route.deferred !== true) continue;
    api.on(route.method, route.path, () => notBuilt({ route: key }));
  }
}
