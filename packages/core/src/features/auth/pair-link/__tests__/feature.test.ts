/**
 * `POST /api/pair-links` through a real server: real better-auth on a temp auth.sqlite, a session
 * from {@link pair}, and a logger that captures every line at trace level, so a test can check
 * that the link never reaches the log.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PairAddressCheckSchema,
  PAIRING_TOKEN_MINUTES,
  type PairLinkView,
  PairLinkViewSchema,
} from "@pi-canopy/shared/devices/pairing";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import type { ServerFeature } from "@/app/feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createPairLinkFeature, type MintPairLink } from "../feature";
import { mintPairLink } from "../pair-link";

const PUBLIC_URL = "https://box.tail.ts.net";
const PAIRING_TOKEN_MS = PAIRING_TOKEN_MINUTES * 60 * 1000;

let dir: string;
let logLines: string[];
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-pair-links-"));
  logLines = [];
});

afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await rm(dir, { recursive: true, force: true });
});

async function boot({
  feature = createPairLinkFeature(),
  port,
  publicUrl,
}: {
  feature?: ServerFeature;
  port?: number;
  publicUrl?: string;
} = {}): Promise<CanopyServer> {
  const log = pino({ level: "trace" }, { write: (line: string) => void logLines.push(line) });
  const server = await bootTestServer({
    dir,
    features: [feature],
    log,
    ...(port === undefined ? {} : { port }),
    ...(publicUrl === undefined ? {} : { publicUrl }),
  });
  open.push(server);
  return server;
}

function postPairLink(server: CanopyServer, headers: Record<string, string> = {}) {
  return server.app.request(`${TEST_ORIGIN}/api/pair-links`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: TEST_ORIGIN, ...headers },
    body: JSON.stringify({ requestId: "pair-links-1" }),
  });
}

async function mintOverApi(server: CanopyServer): Promise<{
  res: Response;
  link: PairLinkView;
}> {
  const { token } = await pair(server);
  const res = await postPairLink(server, { authorization: `Bearer ${token}` });
  expect(res.status).toBe(200);
  return { res, link: PairLinkViewSchema.parse(await res.json()) };
}

function ottOf(url: string): string {
  const ott = new URLSearchParams(new URL(url).hash.slice(1)).get("ott");
  if (ott === null) throw new Error("link has no ott");
  return ott;
}

/** The link, its token, and the token as it appears URL-encoded, none of which may be logged. */
function expectNotLogged(url: string): void {
  const token = ottOf(url);
  const log = logLines.join("");
  expect(logLines.length).toBeGreaterThan(0);
  for (const secret of new Set([url, token, encodeURIComponent(token)])) {
    expect(log).not.toContain(secret);
  }
}

describe("GET /api/pair-links/address", () => {
  it("is 401 without a session", async () => {
    const server = await boot();
    expect((await server.app.request(`${TEST_ORIGIN}/api/pair-links/address`)).status).toBe(401);
  });

  it("finds the server that listens at the link's origin", async () => {
    const server = await boot({ port: 0 });
    const { port } = await server.listen();
    const { token } = await pair(server);
    const origin = `http://127.0.0.1:${port}`;
    const res = await fetch(`${origin}/api/pair-links/address`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(PairAddressCheckSchema.parse(await res.json())).toEqual({
      origin,
      result: "this_server",
    });
  });
});

describe("POST /api/pair-links", () => {
  it("is 401 without a session", async () => {
    const server = await boot();
    const res = await postPairLink(server);
    expect(res.status).toBe(401);
    expect(ApiErrorSchema.parse(await res.json()).error.code).toBe("unauthorized");
  });

  it("mints a single-use link at the configured origin, not cached, expiring after PAIRING_TOKEN_MINUTES", async () => {
    const server = await boot();
    const before = Date.now();
    const { res, link } = await mintOverApi(server);
    const after = Date.now();

    expect(link.url.startsWith(`${TEST_ORIGIN}/pair#ott=`)).toBe(true);
    const expiresAt = Date.parse(link.expiresAt);
    expect(expiresAt).toBeGreaterThanOrEqual(before + PAIRING_TOKEN_MS);
    expect(expiresAt).toBeLessThanOrEqual(after + PAIRING_TOKEN_MS);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(link.reachable).toBe(false);
    expect(link.localOrigin).toBe(TEST_ORIGIN);

    // The link pairs another device, once.
    const verify = (token: string) =>
      server.app.request(`${TEST_ORIGIN}/api/auth/one-time-token/verify`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: TEST_ORIGIN },
        body: JSON.stringify({ token }),
      });
    expect((await verify(ottOf(link.url))).status).toBe(200);
    expect((await verify(ottOf(link.url))).status).toBe(400);

    expectNotLogged(link.url);
  });

  it("mints a new link on every call", async () => {
    const server = await boot();
    const { token } = await pair(server);
    const auth = { authorization: `Bearer ${token}` };
    const first = PairLinkViewSchema.parse(await (await postPairLink(server, auth)).json());
    const second = PairLinkViewSchema.parse(await (await postPairLink(server, auth)).json());
    expect(ottOf(second.url)).not.toBe(ottOf(first.url));
  });

  it("links to an https publicUrl and calls it reachable", async () => {
    const server = await boot({ publicUrl: PUBLIC_URL });
    const { link } = await mintOverApi(server);
    expect(link.url.startsWith(`${PUBLIC_URL}/pair#ott=`)).toBe(true);
    expect(link.reachable).toBe(true);
    // The proxy forwards to the server's own origin, not to publicUrl.
    expect(link.localOrigin).toBe(TEST_ORIGIN);
    expectNotLogged(link.url);
  });

  it("names the server's own origin on a non-default port", async () => {
    const { link } = await mintOverApi(await boot({ port: 7555 }));
    expect(link.localOrigin).toBe("http://127.0.0.1:7555");
  });

  it("names the server's own origin, not a loopback publicUrl's proxy", async () => {
    const { link } = await mintOverApi(
      await boot({ port: 7555, publicUrl: "http://localhost:8080" }),
    );
    expect(link.url.startsWith("http://localhost:8080/pair#ott=")).toBe(true);
    expect(link.localOrigin).toBe("http://127.0.0.1:7555");
  });

  it("uses the port the server listens on when config.json asks for port 0", async () => {
    const server = await boot({ port: 0 });
    const { port } = await server.listen();
    const { token } = await pair(server);
    const res = await fetch(`http://127.0.0.1:${port}/api/pair-links`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ requestId: "pair-links-port" }),
    });
    expect(res.status).toBe(200);
    const link = PairLinkViewSchema.parse(await res.json());
    expect(link.url.startsWith(`http://127.0.0.1:${port}/pair#ott=`)).toBe(true);
    expect(link.localOrigin).toBe(`http://127.0.0.1:${port}`);
  });

  it("logs neither the link nor its token when the request fails after minting", async () => {
    let minted: string | undefined;
    const mintThenFail: MintPairLink = async ({ auth, origin }) => {
      const link = await mintPairLink({ opened: { auth }, origin });
      minted = link.url;
      throw new Error("pairing link store failed");
    };
    const server = await boot({ feature: createPairLinkFeature({ mint: mintThenFail }) });
    const { token } = await pair(server);

    const res = await postPairLink(server, { authorization: `Bearer ${token}` });

    expect(res.status).toBe(500);
    expect(ApiErrorSchema.parse(await res.json()).error.code).toBe("internal");
    expect(logLines.join("")).toContain("request failed");
    if (minted === undefined) throw new Error("the mint never ran");
    expectNotLogged(minted);
  });
});
