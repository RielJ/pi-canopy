/** PIN sign-in over HTTP with an https `publicUrl`, through a real server and a real better-auth. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serverPathsFor } from "@/app/config";
import { runCliCommand } from "@/app/cli/cli";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { PIN_CODES } from "../pin-plugin";

const PUBLIC = "https://box.tail.ts.net";
const PIN = "246810";
const HERE = { host: "127.0.0.1:7420", origin: TEST_ORIGIN };

let dir: string;
let server: CanopyServer;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-pin-"));
  server = await bootTestServer({ dir, publicUrl: PUBLIC });
  const code = await runCliCommand({
    command: { kind: "set-pin" },
    paths: serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") }),
    env: {},
    io: { out: { write: () => true }, err: { write: () => true } },
    askPin: async () => PIN,
  });
  if (code !== 0) throw new Error("canopy pin failed");
});
afterEach(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

function request({
  path,
  body,
  headers = HERE,
  remoteAddress = "127.0.0.1",
}: {
  path: string;
  /** Present: a POST. */
  body?: unknown;
  headers?: Record<string, string>;
  remoteAddress?: string;
}): Promise<Response> {
  return Promise.resolve(
    server.app.request(
      `http://${headers["host"]}${path}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: { ...headers, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { incoming: { socket: { remoteAddress } } },
    ),
  );
}

const signIn = (
  pin: string,
  from: { headers?: Record<string, string>; remoteAddress?: string } = {},
) => request({ path: "/api/auth/pin/sign-in", body: { pin }, ...from });

function sessionCookie(res: Response): string {
  const cookie = res.headers.getSetCookie().find((c) => c.includes("better-auth.session_token="));
  if (cookie === undefined) throw new Error("no session cookie");
  return cookie;
}

describe("a dev server beside the released one", () => {
  it("has a cookie of its own, so one browser stays signed in to both", async () => {
    const released = await pair(server);
    const devDir = join(dir, "dev");
    const dev = await bootTestServer({ dir: devDir, publicUrl: PUBLIC, devCookies: true });
    try {
      const own = await pair(dev);
      const name = (cookie: string) => cookie.split("=")[0];
      expect(name(own.cookie)).toMatch(/better-auth\.dev\.session_token$/);
      expect(name(own.cookie)).not.toBe(name(released.cookie));
      // The browser sends both cookies to both ports.
      const headers = { ...HERE, cookie: `${released.cookie}; ${own.cookie}` };
      for (const app of [server.app, dev.app]) {
        const res = await app.request(`${TEST_ORIGIN}/api/auth/get-session`, { headers });
        expect(await res.json()).toMatchObject({ user: { email: "owner@pi-canopy.local" } });
      }
    } finally {
      await dev.close();
    }
  });

  it("names the command that sets its own PIN, not the released server's", async () => {
    const dev = await bootTestServer({ dir: join(dir, "dev"), devCookies: true });
    try {
      const res = await dev.app.request(
        `${TEST_ORIGIN}/api/auth/pin/status`,
        { headers: HERE },
        { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
      );
      expect(await res.json()).toEqual({ set: false, command: "just dev-canopy" });
    } finally {
      await dev.close();
    }
  });
});

describe("PIN sign-in", () => {
  it("signs in with a cookie a browser keeps over http, and that cookie opens the API", async () => {
    const res = await signIn(PIN);
    expect(res.status).toBe(200);
    const setCookie = sessionCookie(res);
    expect(setCookie).toMatch(/^better-auth\.session_token=/);
    expect(setCookie).not.toMatch(/;\s*Secure/i);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);

    const cookie = setCookie.split(";")[0] ?? "";
    // 404: past the session check, on a path no feature has.
    const api = await request({ path: "/api/nope", headers: { ...HERE, cookie } });
    expect(api.status).toBe(404);
    // The preview proxy checks the cookie alone, without the host it came with.
    expect(await server.auth.api.getSession({ headers: new Headers({ cookie }) })).not.toBeNull();
  });

  it("refuses a changed cookie", async () => {
    const cookie = `${(sessionCookie(await signIn(PIN)).split(";")[0] ?? "").slice(0, -12)}AAAAAAAAAAAA`;
    expect((await request({ path: "/api/nope", headers: { ...HERE, cookie } })).status).toBe(401);
  });

  it("signs out: the cookie it clears is the plain one", async () => {
    const cookie = sessionCookie(await signIn(PIN)).split(";")[0] ?? "";
    const res = await request({
      path: "/api/auth/sign-out",
      body: {},
      headers: { ...HERE, cookie },
    });
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).toMatch(/^better-auth\.session_token=;.*Max-Age=0/i);
    expect((await request({ path: "/api/nope", headers: { ...HERE, cookie } })).status).toBe(401);
  });

  it.each([
    [
      "Tailscale Serve",
      { headers: { host: "box.tail.ts.net", origin: PUBLIC, "x-forwarded-for": "100.64.0.2" } },
    ],
    ["another device", { remoteAddress: "192.168.1.9" }],
    ["a proxy on this machine", { headers: { ...HERE, "x-forwarded-for": "10.0.0.2" } }],
    ["a page of another site", { headers: { ...HERE, origin: "https://evil.example" } }],
    [
      "a page on another port, such as a preview",
      { headers: { ...HERE, origin: "http://127.0.0.1:9000" } },
    ],
  ])("refuses the right PIN from %s", async (_name, from) => {
    const res = await signIn(PIN, from);
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("tells another device nothing about the PIN", async () => {
    const path = "/api/auth/pin/status";
    expect(await (await request({ path })).json()).toEqual({ set: true, command: "bun canopy" });
    const res = await request({ path, remoteAddress: "192.168.1.9" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: PIN_CODES.notLocal });
  });

  it("says how long to wait after too many wrong PINs", async () => {
    for (let i = 0; i < 4; i++) {
      const res = await signIn("111111");
      expect(await res.json()).toMatchObject({ code: PIN_CODES.wrong, retryAfterSeconds: 0 });
    }
    expect(await (await signIn("111111")).json()).toMatchObject({
      code: PIN_CODES.wrong,
      retryAfterSeconds: 30,
    });
    const locked = await signIn(PIN);
    expect(locked.status).toBe(429);
    expect(await locked.json()).toMatchObject({ code: PIN_CODES.locked });
  });

  it("leaves the cookie Secure through publicUrl", async () => {
    const link = await server.mintPairingLink();
    const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get("ott");
    const res = await server.app.request(`${PUBLIC}/api/auth/one-time-token/verify`, {
      method: "POST",
      headers: { host: "box.tail.ts.net", origin: PUBLIC, "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(sessionCookie(res)).toMatch(/^__Secure-better-auth\.session_token=.*;\s*Secure/i);
  });

  it("a bearer token still wins over a cookie", async () => {
    const { token } = await pair(server);
    const headers = {
      ...HERE,
      authorization: `Bearer ${token}`,
      cookie: "better-auth.session_token=x",
    };
    expect((await request({ path: "/api/nope", headers })).status).toBe(404);
  });
});
