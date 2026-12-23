/** Shell access per device (spec SH-7), through a real server and a real better-auth. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ThisDeviceSchema } from "@pi-canopy/shared/devices/shell-access";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createShellAccessFeature } from "../feature";

const PUBLIC_URL = "https://box.tail.ts.net";
const SessionsSchema = z.array(
  z.object({
    id: z.string(),
    token: z.string(),
    updatedAt: z.string(),
    userAgent: z.string().nullish(),
  }),
);

type Caller = { readonly origin: string; readonly headers: Record<string, string> };
/** A browser on this machine. */
const MAC: Caller = { origin: TEST_ORIGIN, headers: { host: "127.0.0.1:7420" } };
/** A phone through `tailscale serve`, which connects from loopback too. */
const PHONE: Caller = {
  origin: PUBLIC_URL,
  headers: { host: "box.tail.ts.net", "x-forwarded-for": "100.64.0.2" },
};

let dir: string;
let server: CanopyServer;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-shell-access-"));
  server = await bootTestServer({
    dir,
    features: [createShellAccessFeature()],
    publicUrl: PUBLIC_URL,
  });
});

afterEach(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

async function call({
  caller,
  token,
  path,
  method = "GET",
  body,
}: {
  caller: Caller;
  token: string;
  path: string;
  method?: string;
  body?: unknown;
}): Promise<Response> {
  return server.app.request(
    `${caller.origin}/api${path}`,
    {
      method,
      headers: {
        ...caller.headers,
        origin: caller.origin,
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
  );
}

async function sessionOf(token: string) {
  const res = await call({ caller: MAC, token, path: "/auth/list-sessions" });
  // The bearer token is `<session token>.<signature>`.
  const found = SessionsSchema.parse(await res.json()).find((session) =>
    decodeURIComponent(token).startsWith(`${session.token}.`),
  );
  if (found === undefined) throw new Error("the session is not listed");
  return found;
}

async function thisDevice(caller: Caller, token: string) {
  const res = await call({ caller, token, path: "/devices/current" });
  return ThisDeviceSchema.parse(await res.json());
}

function setShells(input: { caller: Caller; token: string; id: string; allowed: boolean }) {
  return call({
    caller: input.caller,
    token: input.token,
    path: `/devices/${input.id}/shells`,
    method: "PUT",
    body: { requestId: "shells-1", allowed: input.allowed },
  });
}

describe("shell access", () => {
  it("is on for this machine and off for a paired device", async () => {
    const { token } = await pair(server);
    expect(await thisDevice(MAC, token)).toEqual({ local: true, shells: true });
    expect(await thisDevice(PHONE, token)).toEqual({ local: false, shells: false });
  });

  it("is switched on and off for one device from this machine", async () => {
    const mac = await pair(server);
    const phone = await pair(server);
    const other = await pair(server);
    const before = await sessionOf(phone.token);

    const on = await setShells({ caller: MAC, token: mac.token, id: before.id, allowed: true });
    expect(on.status).toBe(200);
    expect(await thisDevice(PHONE, phone.token)).toEqual({ local: false, shells: true });
    expect(await thisDevice(PHONE, other.token)).toEqual({ local: false, shells: false });
    // "Last active" in Settings does not move.
    expect((await sessionOf(phone.token)).updatedAt).toBe(before.updatedAt);

    await setShells({ caller: MAC, token: mac.token, id: before.id, allowed: false });
    expect(await thisDevice(PHONE, phone.token)).toEqual({ local: false, shells: false });
  });

  it("cannot be switched on by a paired device, for itself or through better-auth", async () => {
    const { token } = await pair(server);
    const { id } = await sessionOf(token);

    const res = await setShells({ caller: PHONE, token, id, allowed: true });
    expect(res.status).toBe(403);
    expect(ApiErrorSchema.parse(await res.json()).error.code).toBe("local_only");

    const direct = await call({
      caller: PHONE,
      token,
      path: "/auth/update-session",
      method: "POST",
      body: { shellAccess: true },
    });
    expect(direct.status).toBe(400);
    expect(await thisDevice(PHONE, token)).toEqual({ local: false, shells: false });
  });

  it("names a paired device by the browser of its first request, and keeps that name", async () => {
    const { token } = await pair(server);
    expect((await sessionOf(token)).userAgent).toBe("");
    const from = (userAgent: string): Caller => ({
      ...PHONE,
      headers: { ...PHONE.headers, "user-agent": userAgent },
    });
    await thisDevice(from("iPhone Safari"), token);
    await thisDevice(from("something else"), token);
    expect((await sessionOf(token)).userAgent).toBe("iPhone Safari");
  });

  it("answers 404 for a device that is gone", async () => {
    const { token } = await pair(server);
    const res = await setShells({ caller: MAC, token, id: "gone", allowed: true });
    expect(res.status).toBe(404);
  });
});
