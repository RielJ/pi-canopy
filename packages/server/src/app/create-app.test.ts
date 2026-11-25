import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/api/endpoints";
import { MAX_SEND_MESSAGE_BODY_BYTES } from "@pi-canopy/shared/api/image-attachment";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_API_BODY_BYTES } from "./create-app";
import type { CanopyServer } from "./create-server";
import type { ServerFeature } from "./feature";
import { bootTestServer, pair, TEST_ORIGIN } from "./testing";
import { version } from "./version";

let dir: string;
let server: CanopyServer;

const throwingFeature: ServerFeature = {
  name: "throws",
  routes: ({ api }) => {
    api.get("/boom", () => {
      throw new Error("database at /Users/secret/harness.sqlite is locked");
    });
  },
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-app-"));
  server = await bootTestServer({ dir, features: [throwingFeature] });
});

afterEach(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(server.app.request(`${TEST_ORIGIN}${path}`, { headers }));
}

/** Status and ApiError code of a response; throws if the body is not an ApiError. */
async function apiError(res: Response): Promise<{ status: number; code: string }> {
  const body = ApiErrorSchema.parse(await res.json());
  return { status: res.status, code: body.error.code };
}

describe("GET /healthz", () => {
  it("returns ok and the version without a session", async () => {
    const res = await get("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version });
  });
});

describe("AC-8 HTTP: /api/* needs a valid session", () => {
  it("401 with no session", async () => {
    expect(await apiError(await get("/api/boom"))).toEqual({ status: 401, code: "unauthorized" });
  });

  it("401 with a bearer token that is not a session", async () => {
    const res = await get("/api/boom", { authorization: "Bearer not-a-session-token" });
    expect(await apiError(res)).toEqual({ status: 401, code: "unauthorized" });
  });

  it("passes a valid bearer session and a valid cookie session", async () => {
    const { token, cookie } = await pair(server);
    expect(await apiError(await get("/api/nope", { authorization: `Bearer ${token}` }))).toEqual({
      status: 404,
      code: "not_found",
    });
    expect(await apiError(await get("/api/nope", { cookie }))).toEqual({
      status: 404,
      code: "not_found",
    });
  });

  it("401 after the session is revoked (sign-out)", async () => {
    const { token, cookie } = await pair(server);
    const out = await server.app.request(`${TEST_ORIGIN}/api/auth/sign-out`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, origin: TEST_ORIGIN },
    });
    expect(out.status).toBe(200);
    expect(await apiError(await get("/api/nope", { authorization: `Bearer ${token}` }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
    expect(await apiError(await get("/api/nope", { cookie }))).toEqual({
      status: 401,
      code: "unauthorized",
    });
  });
});

describe("request body limit", () => {
  it("413 with the ApiError shape over the default limit", async () => {
    const { token } = await pair(server);
    const res = await server.app.request(`${TEST_ORIGIN}/api/threads`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: "x".repeat(DEFAULT_API_BODY_BYTES + 1),
    });
    expect(await apiError(res)).toEqual({ status: 413, code: "bad_request" });
  });

  it("send-message allows its larger limit and 413s above it", async () => {
    const { token } = await pair(server);
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const path = `${TEST_ORIGIN}/api/threads/t1/messages`;
    const under = await server.app.request(path, {
      method: "POST",
      headers,
      body: "x".repeat(DEFAULT_API_BODY_BYTES + 1),
    });
    // Past the limit check; no messages route is mounted yet, so 404.
    expect(await apiError(under)).toEqual({ status: 404, code: "not_found" });
    const over = await server.app.request(path, {
      method: "POST",
      headers,
      body: "x".repeat(MAX_SEND_MESSAGE_BODY_BYTES + 1),
    });
    expect(await apiError(over)).toEqual({ status: 413, code: "bad_request" });
  });

  it.each(["/api/roots", "/api/projects/p1/improve"])(
    "%s takes images, so it allows the send-message limit",
    async (route) => {
      const { token } = await pair(server);
      const res = await server.app.request(`${TEST_ORIGIN}${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: "x".repeat(DEFAULT_API_BODY_BYTES + 1),
      });
      // Past the limit check; no feature routes are mounted here, so 404.
      expect(await apiError(res)).toEqual({ status: 404, code: "not_found" });
    },
  );

  it("413 on a streamed body with no content-length", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(DEFAULT_API_BODY_BYTES + 1));
        controller.close();
      },
    });
    const res = await server.app.request(`${TEST_ORIGIN}/api/auth/one-time-token/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    });
    expect(await apiError(res)).toEqual({ status: 413, code: "bad_request" });
  });
});

describe("error handler", () => {
  it("returns a fixed 500 ApiError and hides the thrown message", async () => {
    const { token } = await pair(server);
    const res = await get("/api/boom", { authorization: `Bearer ${token}` });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(ApiErrorSchema.parse(JSON.parse(text))).toEqual({
      error: { code: "internal", message: "Internal server error" },
    });
    expect(text).not.toContain("secret");
    expect(text).not.toContain("at ");
  });
});

describe("host check", () => {
  it("403s a Host that is not loopback or configured", async () => {
    const res = await server.app.request("http://attacker.example:7420/healthz");
    expect(await apiError(res)).toEqual({ status: 403, code: "bad_request" });
  });

  it("accepts localhost", async () => {
    const res = await server.app.request("http://localhost:7420/healthz");
    expect(res.status).toBe(200);
  });
});

describe("pairing over HTTP", () => {
  it("sign-up is rejected", async () => {
    const res = await server.app.request(`${TEST_ORIGIN}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: TEST_ORIGIN },
      body: JSON.stringify({ email: "x@example.com", password: "hunter22hunter22", name: "x" }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
