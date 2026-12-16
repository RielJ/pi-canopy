import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import type { ContractRoute } from "@pi-canopy/shared/route";
import { RequestIdSchema } from "@pi-canopy/shared/route";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { Hono } from "hono";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { handleApiError, unsupported } from "../errors";
import { registerDeferred, registerRoute } from "../register-route";

const echo = {
  method: "POST",
  path: "/things/:id",
  params: z.object({ id: z.string().min(1) }),
  body: z.object({ requestId: RequestIdSchema, count: z.number().int() }),
  response: z.object({ id: z.string(), doubled: z.number() }),
} as const satisfies ContractRoute;

const list = {
  method: "GET",
  path: "/things",
  query: z.object({ limit: z.coerce.number().int().optional() }),
  response: z.object({ limit: z.number().nullable() }),
} as const satisfies ContractRoute;

function newApi(): Hono {
  const api = new Hono();
  api.onError(handleApiError({ log: pino({ level: "silent" }) }));
  return api;
}

function post(api: Hono, path: string, body: unknown): Promise<Response> {
  return Promise.resolve(
    api.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("registerRoute", () => {
  it("answers a valid call with the handler's typed result", async () => {
    const api = newApi();
    registerRoute(api, echo, ({ params, body }) => ({ id: params.id, doubled: body.count * 2 }));
    const response = await post(api, "/things/a1", { requestId: "r1", count: 21 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: "a1", doubled: 42 });
  });

  it("parses the query with the route's schema", async () => {
    const api = newApi();
    registerRoute(api, list, ({ query }) => ({ limit: query.limit ?? null }));
    expect(await (await api.request("/things?limit=5")).json()).toEqual({ limit: 5 });
    expect(await (await api.request("/things")).json()).toEqual({ limit: null });
    const bad = await api.request("/things?limit=abc");
    expect(bad.status).toBe(400);
  });

  it("answers bad_request for a body that fails the schema, without calling the handler", async () => {
    const api = newApi();
    let called = false;
    registerRoute(api, echo, () => {
      called = true;
      return { id: "x", doubled: 0 };
    });
    const response = await post(api, "/things/a1", { requestId: "r1", count: "many" });
    expect(response.status).toBe(400);
    const body = ApiErrorSchema.parse(await response.json());
    expect(body.error.code).toBe("bad_request");
    expect(body.error.message).toMatch(/^count: /);
    expect(called).toBe(false);
  });

  it("answers bad_request for a body without a requestId and for malformed JSON", async () => {
    const api = newApi();
    registerRoute(api, echo, () => ({ id: "x", doubled: 0 }));
    expect((await post(api, "/things/a1", { count: 1 })).status).toBe(400);
    const malformed = await api.request("/things/a1", { method: "POST", body: "{nope" });
    expect(malformed.status).toBe(400);
    expect(ApiErrorSchema.parse(await malformed.json()).error.message).toMatch(/JSON/);
  });

  it("answers a 500 that names the route when the response does not match its schema", async () => {
    const api = newApi();
    // @ts-expect-error: the handler's result is wrong on purpose
    registerRoute(api, echo, () => ({ id: "x", doubled: "two" }));
    const response = await post(api, "/things/a1", { requestId: "r1", count: 1 });
    expect(response.status).toBe(500);
    const body = ApiErrorSchema.parse(await response.json());
    expect(body.error.code).toBe("internal");
    expect(body.error.message).toContain("POST /things/:id");
    expect(body.error.message).toContain("doubled");
  });

  it("answers a thrown unsupported error as 409 with the capability", async () => {
    const api = newApi();
    registerRoute(api, echo, () => {
      throw unsupported({ capability: "fork", message: "This harness cannot fork" });
    });
    const response = await post(api, "/things/a1", { requestId: "r1", count: 1 });
    expect(response.status).toBe(409);
    expect(ApiErrorSchema.parse(await response.json()).error).toEqual({
      code: "unsupported",
      message: "This harness cannot fork",
      details: { capability: "fork" },
    });
  });
});

describe("registerDeferred", () => {
  it("answers every deferred contract route with 501 not_built", async () => {
    const api = newApi();
    registerDeferred(api);
    const deferred = Object.entries(contractRoutes).filter(([, route]) => "deferred" in route);
    expect(deferred.length).toBeGreaterThan(0);
    for (const [name, route] of deferred) {
      const path = route.path.replace(/:[A-Za-z]+/g, "x");
      const response = await api.request(path, { method: route.method });
      const body = ApiErrorSchema.parse(await response.json());
      expect({ name, status: response.status, code: body.error.code }).toEqual({
        name,
        status: 501,
        code: "not_built",
      });
      expect(body.error.message).toContain(name);
    }
  });

  it("leaves a route that is not deferred unregistered", async () => {
    const api = newApi();
    registerDeferred(api);
    const response = await api.request("/pair-links", { method: "POST" });
    expect(response.status).toBe(404);
  });
});
