import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer } from "@/app/testing";
import { revokeAllOwnerSessions } from "../../owner";
import type { TailscaleNode } from "../tailscale-cli";
import { TAILSCALE_SIGN_IN_CODES } from "../tailscale-plugin";

const PUBLIC = "https://box.tail.ts.net";
const OWNER = "owner@example.com";

const PHONE: TailscaleNode = { nodeId: "nPHONE", name: "pixel", login: OWNER, tagged: false };
const NODES: Record<string, TailscaleNode> = {
  "100.64.0.2": PHONE,
  "100.64.0.3": { nodeId: "nTAG", name: "ci", login: "tagged-devices", tagged: true },
  "100.64.0.4": { nodeId: "nGUEST", name: "guest", login: "guest@example.com", tagged: false },
};

let dir: string;
let server: CanopyServer | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "canopy-tailscale-"));
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function boot(
  tailscaleSignIn: boolean | { logins: string[] } = true,
  thisMachineLogin: () => Promise<string> = async () => OWNER,
): Promise<CanopyServer> {
  server = await bootTestServer({
    dir,
    publicUrl: PUBLIC,
    tailscaleSignIn,
    tailscale: { whois: async (ip) => NODES[ip] ?? null, thisMachineLogin },
  });
  return server;
}

/** Headers as `tailscale serve` forwards them for a device at `ip` signed in as `login`. */
function serveHeaders({
  ip = "100.64.0.2",
  login = OWNER,
  host = "box.tail.ts.net",
}: { ip?: string; login?: string | null; host?: string } = {}): Record<string, string> {
  return {
    host,
    origin: PUBLIC,
    "x-forwarded-for": ip,
    ...(login === null ? {} : { "tailscale-user-login": login }),
  };
}

async function signIn(s: CanopyServer, headers: Record<string, string>): Promise<Response> {
  return s.app.request(`${PUBLIC}/api/auth/tailscale/sign-in`, { method: "POST", headers });
}

function cookieOf(res: Response): string {
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (cookie === undefined) throw new Error("no set-cookie");
  return cookie;
}

async function codeOf(res: Response): Promise<unknown> {
  const body: unknown = await res.json();
  return typeof body === "object" && body !== null && "code" in body ? body.code : undefined;
}

describe("sign in with Tailscale", () => {
  it("signs in the owner's tailnet device and names the session after it", async () => {
    const s = await boot();
    const res = await signIn(s, serveHeaders());
    expect(res.status).toBe(200);
    const cookie = cookieOf(res);
    const sessions = await s.auth.api.listSessions({ headers: new Headers({ cookie }) });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ tailscaleNodeId: "nPHONE", tailscaleDeviceName: "pixel" });
    const me = await s.app.request(`${PUBLIC}/api/auth/get-session`, { headers: { cookie } });
    expect(await me.json()).toMatchObject({ user: { email: "owner@pi-canopy.local" } });
  });

  it.each([
    ["the loopback host", serveHeaders({ host: "127.0.0.1:7420" })],
    ["no login header", serveHeaders({ login: null })],
    ["an IP Tailscale does not know", serveHeaders({ ip: "100.64.0.99" })],
    ["a list of forwarded IPs", serveHeaders({ ip: "100.64.0.2, 10.0.0.1" })],
    ["a tagged device", serveHeaders({ ip: "100.64.0.3", login: "tagged-devices" })],
    ["a login that does not match the device", serveHeaders({ login: "guest@example.com" })],
    ["another user's device", serveHeaders({ ip: "100.64.0.4", login: "guest@example.com" })],
  ])("refuses %s", async (_name, headers) => {
    const s = await boot();
    const res = await signIn(s, headers);
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await codeOf(res)).toBe(TAILSCALE_SIGN_IN_CODES.refused);
  });

  it("allows the logins config.json names, and only those", async () => {
    const s = await boot({ logins: ["Guest@Example.com"] });
    expect(
      (await signIn(s, serveHeaders({ ip: "100.64.0.4", login: "guest@example.com" }))).status,
    ).toBe(200);
    expect((await signIn(s, serveHeaders())).status).toBe(403);
  });

  it("answers 404 when tailscaleSignIn is off", async () => {
    const s = await boot(false);
    const res = await signIn(s, serveHeaders());
    expect(res.status).toBe(404);
    expect(await codeOf(res)).toBe(TAILSCALE_SIGN_IN_CODES.off);
  });

  it("stays off when Tailscale cannot name this machine's login", async () => {
    const s = await boot(true, async () => {
      throw new Error("tailscale is not running");
    });
    expect((await signIn(s, serveHeaders())).status).toBe(404);
  });

  it("a revoked device must pair again, and pairing through Serve lets it back in", async () => {
    const s = await boot();
    const cookie = cookieOf(await signIn(s, serveHeaders()));
    const [session] = await s.auth.api.listSessions({ headers: new Headers({ cookie }) });
    if (session === undefined) throw new Error("no session");
    await s.auth.api.revokeSession({
      headers: new Headers({ cookie }),
      body: { token: session.token },
    });

    const blocked = await signIn(s, serveHeaders());
    expect(blocked.status).toBe(403);
    expect(await codeOf(blocked)).toBe(TAILSCALE_SIGN_IN_CODES.deviceSignedOut);

    const link = await s.mintPairingLink();
    const ott = new URLSearchParams(new URL(link.url).hash.slice(1)).get("ott");
    const verify = await s.app.request(`${PUBLIC}/api/auth/one-time-token/verify`, {
      method: "POST",
      headers: { ...serveHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ token: ott }),
    });
    expect(verify.status).toBe(200);
    const paired = await s.auth.api.listSessions({
      headers: new Headers({ cookie: cookieOf(verify) }),
    });
    expect(paired[0]).toMatchObject({ tailscaleNodeId: "nPHONE", tailscaleDeviceName: "pixel" });
    expect((await signIn(s, serveHeaders())).status).toBe(200);
  });

  it("sessions revoke --all signs every Tailscale device out", async () => {
    const s = await boot();
    expect((await signIn(s, serveHeaders())).status).toBe(200);
    expect(await revokeAllOwnerSessions(s.auth)).toBe(1);
    const res = await signIn(s, serveHeaders());
    expect(await codeOf(res)).toBe(TAILSCALE_SIGN_IN_CODES.deviceSignedOut);
  });

  it("an expired session's cleanup does not block its device", async () => {
    const s = await boot();
    const cookie = cookieOf(await signIn(s, serveHeaders()));
    const [session] = await s.auth.api.listSessions({ headers: new Headers({ cookie }) });
    if (session === undefined) throw new Error("no session");
    const { internalAdapter } = await s.auth.$context;
    await internalAdapter.updateSession(session.token, { expiresAt: new Date(Date.now() - 1000) });
    await internalAdapter.deleteSession(session.token);
    expect((await signIn(s, serveHeaders())).status).toBe(200);
  });
});
