/**
 * `pair` and `sessions revoke --all` against a real data dir, with the server stopped and with it
 * running on the same `auth.sqlite` over a real socket. Temp folders only.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ServerPaths, ensureServerDirs, serverPathsFor } from "@/app/config";
import type { CanopyServer } from "@/app/create-server";
import { acquireDataDirLock } from "@/app/data-dir-lock";
import { bootTestServer } from "@/app/testing";
import { type OneShotCommand, runCliCommand } from "../cli";

let dir: string;
let paths: ServerPaths;
let port: number;
let origin: string;
let booted: CanopyServer | undefined;

/** A port nothing listens on right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      probe.close(() => resolve(address.port));
    });
  });
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-cli-"));
  // The same layout `bootTestServer` uses, so the CLI and the server share one data dir.
  paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  // The CLI reads its origin from config.json, as the real server does.
  await writeJson(paths.configJson, { port });
});

afterEach(async () => {
  await booted?.close();
  booted = undefined;
  await rm(dir, { recursive: true, force: true });
});

/** A server listening on `port`, on the CLI's data dir. */
async function boot(): Promise<CanopyServer> {
  booted = await bootTestServer({ dir, port });
  await booted.listen();
  return booted;
}

/** Run a command the way `main.ts` does and collect stdout and stderr. */
async function cli(
  command: OneShotCommand,
  { isTTY = false, typed = null }: { isTTY?: boolean; typed?: string | null } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCliCommand({
    command,
    paths,
    env: {},
    askPin: async () => typed,
    io: {
      out: { isTTY, write: (s: string) => out.push(s) },
      err: { write: (s: string) => err.push(s) },
    },
    log: pino({ level: "silent" }),
  });
  return { code, out: out.join(""), err: err.join("") };
}

/** The one pair URL in the CLI's output. */
function pairUrlIn(output: string): string {
  const urls = output.match(/https?:\/\/\S+\/pair#ott=\S+/g) ?? [];
  expect(urls).toHaveLength(1);
  const [url] = urls;
  if (url === undefined) throw new Error("no pair url");
  return url;
}

function ottOf(url: string): string {
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get("ott");
  if (token === null) throw new Error(`no ott in ${url}`);
  return token;
}

/** `POST /one-time-token/verify` over the socket, as the web app's `/pair` page does. */
async function verifyToken(token: string): Promise<{ status: number; cookie: string | null }> {
  const res = await fetch(`${origin}/api/auth/one-time-token/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ token }),
  });
  const setCookie = res.headers.get("set-cookie");
  return { status: res.status, cookie: setCookie?.split(";")[0] ?? null };
}

/** An authenticated `/api` request: 404 for the unknown path while signed in, 401 when not. */
async function apiStatus(cookie: string): Promise<number> {
  const res = await fetch(`${origin}/api/nope`, { headers: { cookie, origin } });
  return res.status;
}

async function pairDevice(): Promise<string> {
  const { code, out } = await cli({ kind: "pair" });
  expect(code).toBe(0);
  const { status, cookie } = await verifyToken(ottOf(pairUrlIn(out)));
  expect(status).toBe(200);
  if (cookie === null) throw new Error("no cookie");
  return cookie;
}

async function expectVerifiesOnce(url: string): Promise<void> {
  const first = await verifyToken(ottOf(url));
  expect(first.status).toBe(200);
  expect(first.cookie).not.toBeNull();
  const second = await verifyToken(ottOf(url));
  expect(second.status).not.toBe(200);
  expect(second.cookie).toBeNull();
}

describe("pair", () => {
  it("with the server stopped: prints a URL at the configured origin whose ott verifies once", async () => {
    const { code, out, err } = await cli({ kind: "pair" });
    expect({ code, err }).toEqual({ code: 0, err: "" });
    // Not a terminal: the bare URL, no QR block characters.
    expect(out).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/pair#ott=\S+\n$/);
    const url = pairUrlIn(out);
    expect(new URL(url).origin).toBe(origin);

    await boot();
    await expectVerifiesOnce(url);
  });

  it("with the server running: the server accepts the CLI's link, once", async () => {
    await boot();
    const { code, out } = await cli({ kind: "pair" }, { isTTY: true });
    expect(code).toBe(0);
    // A terminal also gets the expiry and the QR code.
    expect(out).toContain("Single use; expires ");
    expect(out).toMatch(/[▀▄█]/);
    await expectVerifiesOnce(pairUrlIn(out));
  });

  it("does not take the data-dir lock: it works while a server holds it", async () => {
    await ensureServerDirs(paths);
    const lock = await acquireDataDirLock({ dataDir: paths.dataDir, port, release: null });
    try {
      const { code, out, err } = await cli({ kind: "pair" });
      expect({ code, err }).toEqual({ code: 0, err: "" });
      expect(out).toMatch(/\/pair#ott=/);
    } finally {
      await lock.release();
    }
  });

  it("points at publicUrl when it is set", async () => {
    await writeJson(paths.configJson, { port, publicUrl: "https://box.tailnet.ts.net" });
    const { code, out } = await cli({ kind: "pair" });
    expect(code).toBe(0);
    expect(new URL(pairUrlIn(out)).origin).toBe("https://box.tailnet.ts.net");
  });

  it("exits 1 with the reason on stderr when config.json is invalid", async () => {
    await writeJson(paths.configJson, { port, publicUrl: "https://box.example/path" });
    const { code, out, err } = await cli({ kind: "pair" });
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("invalid publicUrl");
  });
});

describe("pin", () => {
  async function signIn(pin: string): Promise<number> {
    const res = await fetch(`${origin}/api/auth/pin/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ pin }),
    });
    return res.status;
  }

  it("sets, replaces and removes the PIN of a running server, and never prints it", async () => {
    await boot();
    expect(await signIn("246810")).toBe(404);

    const set = await cli({ kind: "set-pin" }, { typed: "246810" });
    expect(set).toEqual({
      code: 0,
      out: `PIN set. Open ${origin} on this machine and type it.\n`,
      err: "",
    });
    expect(await signIn("246810")).toBe(200);

    await cli({ kind: "set-pin" }, { typed: "135791" });
    expect(await signIn("246810")).toBe(403);
    expect(await signIn("135791")).toBe(200);

    expect((await cli({ kind: "remove-pin" })).out).toMatch(/^PIN removed\./);
    expect(await signIn("135791")).toBe(404);
    expect((await cli({ kind: "remove-pin" })).out).toBe("No PIN is set.\n");
  });

  it.each([
    ["a short PIN", "12345"],
    ["letters", "abcdef"],
    ["a cancelled prompt", null],
  ])("keeps the old PIN after %s", async (_name, typed) => {
    await boot();
    await cli({ kind: "set-pin" }, { typed: "246810" });
    const { code, out, err } = await cli({ kind: "set-pin" }, { typed });
    expect({ code, out }).toEqual({ code: 1, out: "" });
    expect(err).toContain("The PIN did not change.");
    expect(await signIn("246810")).toBe(200);
  });

  it("refuses when the server does not listen on loopback, where a PIN never works", async () => {
    await writeJson(paths.configJson, { port, bind: "192.168.1.20" });
    const { code, err } = await cli({ kind: "set-pin" }, { typed: "246810" });
    expect(code).toBe(1);
    expect(err).toContain("works only at 127.0.0.1");
  });
});

describe("sessions revoke --all", () => {
  it("ends a paired session while the server is up: its next /api request gets 401", async () => {
    await boot();
    const cookie = await pairDevice();
    expect(await apiStatus(cookie)).toBe(404);

    const { code, out, err } = await cli({ kind: "revoke-all-sessions" });
    expect({ code, out, err }).toEqual({
      code: 0,
      out: "Revoked 1 device session. Every device must pair again.\n",
      err: "",
    });
    expect(await apiStatus(cookie)).toBe(401);
  });

  it("revokes every session and unused pair links, and counts them", async () => {
    await boot();
    const cookies = [await pairDevice(), await pairDevice()];
    const unused = await cli({ kind: "pair" });

    const { code, out } = await cli({ kind: "revoke-all-sessions" });
    expect(code).toBe(0);
    expect(out).toBe("Revoked 3 device sessions. Every device must pair again.\n");
    for (const cookie of cookies) expect(await apiStatus(cookie)).toBe(401);
    expect((await verifyToken(ottOf(pairUrlIn(unused.out)))).status).not.toBe(200);
    expect((await cli({ kind: "revoke-all-sessions" })).out).toMatch(
      /^Revoked 0 device sessions\./,
    );
  });

  it("works with the server stopped, on a data dir that never paired", async () => {
    const { code, out } = await cli({ kind: "revoke-all-sessions" });
    expect(code).toBe(0);
    expect(out).toMatch(/^Revoked 0 device sessions\./);
  });
});

describe("auth.sqlite shared between processes", () => {
  it("is in WAL mode", async () => {
    await boot();
    const db = new DatabaseSync(paths.authDb, { readOnly: true });
    try {
      expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    } finally {
      db.close();
    }
  });

  it("makes a writer wait for another process's write lock instead of failing with SQLITE_BUSY", async () => {
    await boot();
    const cookie = await pairDevice();
    const holdMs = 400;
    const lock = await holdWriteLock({ path: paths.authDb, holdMs });

    const started = Date.now();
    const { code, out, err } = await cli({ kind: "revoke-all-sessions" });
    const waited = Date.now() - started;
    await lock.exited;

    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(out).toMatch(/^Revoked 1 device session\./);
    // The delete really did wait for the other process's lock.
    expect(waited).toBeGreaterThanOrEqual(holdMs / 2);
    expect(await apiStatus(cookie)).toBe(401);
  });
});

/**
 * Take `auth.sqlite`'s write lock (`BEGIN IMMEDIATE`) in a child process and hold it for `holdMs`.
 * Resolves once the lock is held, with the child's exit. A child, not this process:
 * `node:sqlite` waits for a busy lock synchronously, so an in-process holder could never let go.
 */
async function holdWriteLock({
  path,
  holdMs,
}: {
  path: string;
  holdMs: number;
}): Promise<{ exited: Promise<void> }> {
  const script = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    db.exec("BEGIN IMMEDIATE");
    process.stdout.write("locked\\n");
    setTimeout(() => { db.exec("COMMIT"); db.close(); }, Number(process.argv[2]));
  `;
  const child = spawn(process.execPath, ["-e", script, path, String(holdMs)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`lock holder exited ${code}`)),
    );
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("locked")) resolve();
    });
    exited.then(() => reject(new Error("lock holder exited before locking")), reject);
  });
  // Wrapped: an async function returning the bare promise would wait for the child's exit.
  return { exited };
}
