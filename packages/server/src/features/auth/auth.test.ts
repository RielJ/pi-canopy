/**
 * Pins pi-canopy's use of better-auth 1.7.27 (spec §8). If an upgrade changes how pairing,
 * sessions, or the owner row behave, these fail.
 */
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureOwner, mintPairingLink, PAIRING_SESSION_MS } from "./owner";
import { loadOrCreateAuthSecret } from "./secret";
import {
  type OpenedAuth,
  openAuth,
  PAIRING_TOKEN_MINUTES,
  SESSION_EXPIRES_IN_SECONDS,
} from "./create-auth";

const ORIGIN = "http://127.0.0.1:7420";
const log = pino({ level: "silent" });

let dir: string;
const opened: OpenedAuth[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-auth-"));
});

afterEach(async () => {
  vi.useRealTimers();
  for (const each of opened.splice(0)) each.close();
  await rm(dir, { recursive: true, force: true });
});

async function boot(): Promise<OpenedAuth> {
  const secret = await loadOrCreateAuthSecret({ path: join(dir, "config", "auth-secret") });
  const result = await openAuth({
    path: join(dir, "auth.sqlite"),
    secret,
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    log,
  });
  opened.push(result);
  return result;
}

function ottFrom(url: string): string {
  const hash = new URL(url).hash;
  const token = new URLSearchParams(hash.slice(1)).get("ott");
  if (token === null) throw new Error(`no ott in ${url}`);
  return token;
}

function verify(auth: OpenedAuth["auth"], token: string): Promise<Response> {
  return auth.handler(
    new Request(`${ORIGIN}/api/auth/one-time-token/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ token }),
    }),
  );
}

function rows(sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(join(dir, "auth.sqlite"), { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}

function asDate(value: unknown): Date {
  if (typeof value === "string" || typeof value === "number") return new Date(value);
  throw new Error(`not a stored date: ${String(value)}`);
}

async function pairedSession(auth: OpenedAuth["auth"]): Promise<{ token: string; res: Response }> {
  const owner = await ensureOwner(auth);
  const link = await mintPairingLink({ auth, owner, origin: ORIGIN });
  const res = await verify(auth, ottFrom(link.url));
  const token = res.headers.get("set-auth-token");
  if (res.status !== 200 || token === null) throw new Error(`verify failed: ${res.status}`);
  return { token, res };
}

describe("auth secret", () => {
  it("is generated once with mode 0600 and read back on later boots", async () => {
    const path = join(dir, "config", "auth-secret");
    const first = await loadOrCreateAuthSecret({ path });
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, "config"))).mode & 0o777).toBe(0o700);
    expect(await loadOrCreateAuthSecret({ path })).toBe(first);
  });
});

describe("owner", () => {
  it("is created once across boots", async () => {
    const first = await boot();
    const id = await ensureOwner(first.auth);
    expect(await ensureOwner(first.auth)).toBe(id);
    first.close();
    opened.splice(0);

    const second = await boot();
    expect(await ensureOwner(second.auth)).toBe(id);
    expect(rows(`select id from "user"`)).toEqual([{ id }]);
  });

  it("a session made on one boot is valid on the next (auth.sqlite and the secret persist)", async () => {
    const first = await boot();
    const { token } = await pairedSession(first.auth);
    first.close();
    opened.splice(0);

    const second = await boot();
    const session = await second.auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    });
    expect(session?.user.email).toBe("owner@pi-canopy.local");
  });
});

describe("pairing one-time token", () => {
  it("works once, sets an httpOnly SameSite=Strict cookie, then fails", async () => {
    const { auth } = await boot();
    const owner = await ensureOwner(auth);
    const link = await mintPairingLink({ auth, owner, origin: ORIGIN });
    expect(link.url).toMatch(/^http:\/\/127\.0\.0\.1:7420\/pair#ott=/);

    const first = await verify(auth, ottFrom(link.url));
    expect(first.status).toBe(200);
    const cookie = first.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("better-auth.session_token=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");

    const again = await verify(auth, ottFrom(link.url));
    expect(again.status).toBe(400);
    expect(again.headers.get("set-cookie")).toBeNull();
  });

  it("fails after it expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { auth } = await boot();
    const owner = await ensureOwner(auth);
    const link = await mintPairingLink({ auth, owner, origin: ORIGIN });
    vi.setSystemTime(Date.now() + (PAIRING_TOKEN_MINUTES * 60 + 1) * 1000);

    const res = await verify(auth, ottFrom(link.url));
    expect(res.status).toBe(400);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("each link gives a distinct session", async () => {
    const { auth } = await boot();
    const a = await pairedSession(auth);
    const b = await pairedSession(auth);
    expect(a.token).not.toBe(b.token);
    expect(rows(`select id from "session"`)).toHaveLength(2);
  });

  it("cannot be generated over HTTP, even with a valid session", async () => {
    const { auth } = await boot();
    const { token } = await pairedSession(auth);
    const res = await auth.handler(
      new Request(`${ORIGIN}/api/auth/one-time-token/generate`, {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Client requests are disabled");
  });

  it("an unused link's session expires with its short window", async () => {
    const { auth } = await boot();
    const owner = await ensureOwner(auth);
    const before = Date.now();
    await mintPairingLink({ auth, owner, origin: ORIGIN });
    const [row] = rows(`select "expiresAt" from "session"`);
    const expiresAt = asDate(row?.["expiresAt"]).getTime();
    // Minting did not refresh it to full length.
    expect(expiresAt).toBeGreaterThanOrEqual(before + PAIRING_SESSION_MS - 1000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + PAIRING_SESSION_MS + 1000);
  });

  it("a used link's session becomes full length on the first getSession", async () => {
    const { auth } = await boot();
    const { token } = await pairedSession(auth);
    const session = await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    });
    const expected = Date.now() + SESSION_EXPIRES_IN_SECONDS * 1000;
    expect(session?.session.expiresAt.getTime()).toBeGreaterThan(expected - 5000);
    expect(session?.session.expiresAt.getTime()).toBeLessThanOrEqual(expected);
  });
});

describe("production boot (F50)", () => {
  it("turns better-auth's rate limit off and logs no client-IP warning", () => {
    const fixture = fileURLToPath(new URL("./prod-boot.fixture.ts", import.meta.url));
    // Resolve tsx from this package: `--import tsx` resolves from the cwd, which is the repo root under `just check`.
    const out = execFileSync(process.execPath, ["--import", import.meta.resolve("tsx"), fixture], {
      // tsx reads `@/` from the cwd's tsconfig: run in packages/server, not the repo root.
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...process.env, NODE_ENV: "production", TEST: "", VITEST: "" },
      encoding: "utf8",
    });
    expect(out).toContain('{"rateLimitEnabled":false}');
    expect(out).not.toMatch(/client IP/i);
  }, 30_000);
});

describe("sign-up", () => {
  it("is rejected and creates no user", async () => {
    const { auth } = await boot();
    await ensureOwner(auth);
    const res = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({ email: "x@example.com", password: "hunter22hunter22", name: "x" }),
      }),
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(rows(`select email from "user"`)).toEqual([{ email: "owner@pi-canopy.local" }]);
  });
});
