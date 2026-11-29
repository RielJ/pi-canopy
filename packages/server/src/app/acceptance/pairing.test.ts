/**
 * Real pairing against real better-auth (spec §8): the link `main.ts` prints, opened the way the web
 * app opens it, over a real loopback socket. The verify body must parse with the web's
 * `SessionSchema` (`packages/web/src/features/auth/auth-api.ts`), copied below because the server
 * cannot import the web package.
 *
 * Findings (better-auth 1.7.27): a used token and a garbage token both get 400
 * `{ "message": "Invalid token" }`; neither gets 401. The web maps 400 and 401 to one
 * "already used, expired, or not a pi-canopy link" text (`features/auth/pair-error.ts`).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ListThreadsResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import {
  type AcceptanceServer,
  api,
  bootAcceptanceServer,
  connectWs,
  FAKE_INDEX_HTML,
  ottOf,
  verifyToken,
} from "./acceptance-server";

/** Same as the web's `SessionSchema`. */
const WebSessionSchema = z.object({
  session: z.object({ id: z.string(), userId: z.string(), expiresAt: z.coerce.date() }),
  user: z.object({ id: z.string() }),
});

const BetterAuthErrorSchema = z.object({ message: z.string() });

let dir: string;
let booted: AcceptanceServer;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-acc-pair-"));
  booted = await bootAcceptanceServer({ dir, provider: createScriptedProvider().provider });
});

afterAll(async () => {
  await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("pairing with the printed link", () => {
  it("opens /pair on the server origin, sets the cookie, and /api/threads answers 200", async () => {
    const link = await booted.server.mintPairingLink({ port: booted.port });
    const url = new URL(link.url);
    expect(url.origin).toBe(booted.origin);
    expect(url.pathname).toBe("/pair");

    // The browser loads the page (the fragment never leaves it), then posts the token.
    const page = await fetch(url.origin + url.pathname);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(FAKE_INDEX_HTML);

    expect((await api(booted, null, "GET", "/threads")).status).toBe(401);

    const verified = await verifyToken(booted.origin, ottOf(link.url));
    expect(verified.status).toBe(200);
    expect(verified.cookie).not.toBeNull();
    const session = WebSessionSchema.parse(verified.json);
    expect(session.session.userId).toBe(session.user.id);
    expect(session.session.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const threads = await api(booted, verified.cookie, "GET", "/threads");
    expect(threads.status).toBe(200);
    ListThreadsResponseSchema.parse(threads.json);

    // The web's AuthGate reads get-session on load; that turns the short pairing session
    // (PAIRING_SESSION_MS) into a full one (owner.ts header comment).
    const res = await fetch(`${booted.origin}/api/auth/get-session`, {
      headers: { cookie: verified.cookie ?? "", origin: booted.origin },
    });
    expect(res.status).toBe(200);
    const refreshed = WebSessionSchema.parse(await res.json());
    expect(refreshed.session.id).toBe(session.session.id);
    const DAY_MS = 24 * 60 * 60 * 1000;
    expect(refreshed.session.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * DAY_MS);
  });

  it("refuses a used token and a garbage token with 400 and no cookie", async () => {
    const link = await booted.server.mintPairingLink({ port: booted.port });
    const token = ottOf(link.url);
    expect((await verifyToken(booted.origin, token)).status).toBe(200);

    const used = await verifyToken(booted.origin, token);
    const garbage = await verifyToken(booted.origin, "not-a-real-token");
    const outcome = (result: typeof used) => ({
      status: result.status,
      cookie: result.cookie,
      message: BetterAuthErrorSchema.parse(result.json).message,
    });
    expect({ used: outcome(used), garbage: outcome(garbage) }).toEqual({
      used: { status: 400, cookie: null, message: "Invalid token" },
      garbage: { status: 400, cookie: null, message: "Invalid token" },
    });
  });

  // No foreign-origin case here: better-auth skips its origin check whenever NODE_ENV is "test"
  // (`better-auth/dist/context/create-context.mjs:211`), and vitest sets it. The browser run in
  // the verify-pi-canopy skill covers the real server instead.
});

/**
 * Behind `tailscale serve` (or any https reverse proxy): the server still listens on loopback, the
 * phone's page is on `publicUrl`. Requests here go straight to the loopback port carrying the
 * Host and Origin the proxied browser request carries.
 */
/** GET `path` on the loopback port with this Host header (fetch does not let a caller set Host). */
function statusWithHost(port: number, host: string, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.once("error", reject);
    req.end();
  });
}

describe("pairing behind an https publicUrl", () => {
  const PUBLIC_URL = "https://box.tail.ts.net";
  let publicDir: string;
  let proxied: AcceptanceServer;

  beforeAll(async () => {
    publicDir = await mkdtemp(join(tmpdir(), "pi-canopy-acc-pair-public-"));
    proxied = await bootAcceptanceServer({
      dir: publicDir,
      provider: createScriptedProvider().provider,
      publicUrl: PUBLIC_URL,
    });
  });

  afterAll(async () => {
    await proxied.server.close();
    await rm(publicDir, { recursive: true, force: true });
  });

  it("links to publicUrl, verifies from its Origin, and sets a Secure session cookie that /api and /ws accept", async () => {
    const link = await proxied.server.mintPairingLink({ port: proxied.port });
    const url = new URL(link.url);
    expect(url.origin).toBe(PUBLIC_URL);
    expect(url.pathname).toBe("/pair");

    // The proxy forwards the phone's Host; the server answers to it.
    expect(await statusWithHost(proxied.port, "box.tail.ts.net", "/pair")).toBe(200);

    const verified = await verifyToken(proxied.origin, ottOf(link.url), { pageOrigin: PUBLIC_URL });
    expect(verified.status).toBe(200);
    WebSessionSchema.parse(verified.json);
    // better-auth picks the `__Secure-` prefix and `Secure` from the https baseURL
    // (create-server.ts cites the dist lines).
    const attributes = (verified.setCookie ?? "").split(";").map((part) => part.trim());
    expect(verified.cookie).toMatch(/^__Secure-better-auth\.session_token=/);
    expect(attributes).toContain("Secure");
    expect(attributes).toContain("HttpOnly");
    expect(attributes).toContain("SameSite=Strict");

    const cookie = verified.cookie ?? "";
    const threads = await api(proxied, cookie, "GET", "/threads");
    expect(threads.status).toBe(200);
    // What the web's AuthGate reads on load, from the public origin.
    const session = await fetch(`${proxied.origin}/api/auth/get-session`, {
      headers: { cookie, origin: PUBLIC_URL },
    });
    expect(session.status).toBe(200);
    expect(WebSessionSchema.parse(await session.json()).user.id).toMatch(/.+/);

    // The sync WS checks Origin against trustedOrigins, then reads the prefixed cookie.
    const ws = await connectWs({ port: proxied.port, origin: PUBLIC_URL, cookie });
    expect(ws.kind).toBe("open");
    if (ws.kind === "open") await ws.client.close();
    const foreign = await connectWs({ port: proxied.port, origin: "https://evil.example", cookie });
    expect(foreign).toEqual({ kind: "refused", status: 403 });
  });

  it("refuses a Host that is neither loopback nor the publicUrl host", async () => {
    expect(await statusWithHost(proxied.port, "evil.example", "/pair")).toBe(403);
  });
});
