/**
 * `pair` and `sessions revoke --all` against a real data dir, with the server stopped and with it
 * running on the same `auth.sqlite` over a real socket.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import {
  type AcceptanceServer,
  api,
  bootAcceptanceServer,
  freePort,
  ottOf,
  pairOverHttp,
  verifyToken,
} from "@/app/acceptance/acceptance-server";
import { type ServerPaths, serverPathsFor } from "@/app/config";
import { writeJson } from "@/app/testing";
import { runCliCommand, type OneShotCommand } from "./cli";

let dir: string;
let paths: ServerPaths;
let port: number;
let booted: AcceptanceServer | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-cli-"));
  // The same layout `bootAcceptanceServer` uses, so the CLI and the server share one data dir.
  paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  port = await freePort();
  // The CLI reads its origin from config.json, as the real server does.
  await writeJson(paths.configJson, { port });
});

afterEach(async () => {
  await booted?.server.close();
  booted = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function boot(): Promise<AcceptanceServer> {
  booted = await bootAcceptanceServer({ dir, provider: createScriptedProvider().provider, port });
  return booted;
}

/** Run a command the way `main.ts` does and collect stdout and stderr. */
async function cli(command: OneShotCommand, { isTTY = false }: { isTTY?: boolean } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCliCommand({
    command,
    paths,
    env: {},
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

async function expectVerifiesOnce(origin: string, url: string): Promise<void> {
  const first = await verifyToken(origin, ottOf(url));
  expect(first.status).toBe(200);
  expect(first.cookie).not.toBeNull();
  const second = await verifyToken(origin, ottOf(url));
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
    expect(new URL(url).origin).toBe(`http://127.0.0.1:${port}`);

    const server = await boot();
    await expectVerifiesOnce(server.origin, url);
  });

  it("with the server running: the server accepts the CLI's link, once", async () => {
    const server = await boot();
    const { code, out } = await cli({ kind: "pair" }, { isTTY: true });
    expect(code).toBe(0);
    // A terminal also gets the expiry and the QR code.
    expect(out).toContain("Single use; expires ");
    expect(out).toMatch(/[▀▄█]/);
    await expectVerifiesOnce(server.origin, pairUrlIn(out));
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

describe("sessions revoke --all", () => {
  it("ends a paired session while the server is up: its next /api request gets 401", async () => {
    const server = await boot();
    const cookie = await pairOverHttp(server);
    expect((await api(server, cookie, "GET", "/threads")).status).toBe(200);

    const { code, out, err } = await cli({ kind: "revoke-all-sessions" });
    expect({ code, out, err }).toEqual({
      code: 0,
      out: "Revoked 1 device session. Every device must pair again.\n",
      err: "",
    });
    expect((await api(server, cookie, "GET", "/threads")).status).toBe(401);
  });

  it("revokes every session and unused pair links, and counts them", async () => {
    const server = await boot();
    const cookies = [await pairOverHttp(server), await pairOverHttp(server)];
    const unused = await cli({ kind: "pair" });

    const { code, out } = await cli({ kind: "revoke-all-sessions" });
    expect(code).toBe(0);
    expect(out).toBe("Revoked 3 device sessions. Every device must pair again.\n");
    for (const cookie of cookies) {
      expect((await api(server, cookie, "GET", "/threads")).status).toBe(401);
    }
    expect((await verifyToken(server.origin, ottOf(pairUrlIn(unused.out)))).status).not.toBe(200);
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
    const server = await boot();
    const cookie = await pairOverHttp(server);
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
    expect((await api(server, cookie, "GET", "/threads")).status).toBe(401);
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
