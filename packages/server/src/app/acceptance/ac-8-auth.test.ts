/**
 * AC-8 auth (spec §10), on the full server over a real socket: every `/api` route needs a session,
 * and the `/ws` upgrade needs both a session and the server's own Origin. The positive control
 * (paired cookie, own origin) shows the refusals come from the checks, not from a broken server.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import {
  type AcceptanceServer,
  api,
  bootAcceptanceServer,
  connectWs,
  pairOverHttp,
} from "./acceptance-server";

let dir: string;
let booted: AcceptanceServer;
let cookie: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-acc-auth-"));
  booted = await bootAcceptanceServer({ dir, provider: createScriptedProvider().provider });
  cookie = await pairOverHttp(booted);
});

afterAll(async () => {
  await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

/** Every route in the shared table, with `:params` filled in. */
const ROUTES = Object.values(apiRoutes).map((route) => ({
  method: route.method,
  path: route.path.replace(/:[A-Za-z]+/g, "x"),
}));

describe("AC-8: /api needs a session", () => {
  it("answers 401 on every shared route without a cookie, and with a forged one", async () => {
    expect(ROUTES.length).toBeGreaterThan(10);
    const seen: string[] = [];
    for (const { method, path } of ROUTES) {
      for (const sent of [null, "better-auth.session_token=forged.value"]) {
        const res = await api(booted, sent, method, path, method === "GET" ? undefined : {});
        seen.push(`${method} ${path} ${sent === null ? "none" : "forged"} ${res.status}`);
      }
    }
    expect(seen.filter((line) => !line.endsWith(" 401"))).toEqual([]);
  });

  it("answers 200 with the paired cookie (control)", async () => {
    expect((await api(booted, cookie, "GET", "/threads")).status).toBe(200);
  });
});

describe("AC-8: /ws needs a session and the server's origin", () => {
  it("refuses a foreign Origin even with a valid session", async () => {
    const upgrade = await connectWs({ port: booted.port, origin: "http://evil.example", cookie });
    expect(upgrade).toEqual({ kind: "refused", status: 403 });
  });

  it("refuses no Origin header", async () => {
    const upgrade = await connectWs({ port: booted.port, origin: null, cookie });
    expect(upgrade).toEqual({ kind: "refused", status: 403 });
  });

  it("refuses the server's origin without a session", async () => {
    const upgrade = await connectWs({ port: booted.port, origin: booted.origin, cookie: null });
    expect(upgrade).toEqual({ kind: "refused", status: 401 });
  });

  it("opens with the paired cookie from the server's origin (control)", async () => {
    const upgrade = await connectWs({ port: booted.port, origin: booted.origin, cookie });
    expect(upgrade.kind).toBe("open");
    if (upgrade.kind === "open") await upgrade.client.close();
  });
});
