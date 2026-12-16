/**
 * The Settings Devices section lists the owner's sessions through better-auth's `GET /list-sessions`.
 * That route runs `freshSessionMiddleware` (better-auth 1.7.27 `dist/api/routes/session.mjs:334-346`),
 * which rejects a session whose `createdAt` is older than `session.freshAge` (default 1 day) with
 * 403 SESSION_NOT_FRESH. A refresh never moves `createdAt`, so without `freshAge: 0` a device paired
 * more than a day ago could not list (or, from the list, revoke) any session.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenedAuth } from "../create-auth";
import { AUTH_TEST_ORIGIN, authRows, bootTestAuth, pairedSession } from "./testing";

const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

let dir: string;
let opened: OpenedAuth | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-auth-fresh-"));
});

afterEach(async () => {
  opened?.close();
  opened = undefined;
  await rm(dir, { recursive: true, force: true });
});

/** Move every session's `createdAt` back by `ms`, keeping the column's stored type. */
function backdateSessions(ms: number): void {
  const db = new DatabaseSync(join(dir, "auth.sqlite"));
  try {
    const sessions = db.prepare(`select id, "createdAt" from "session"`).all();
    const update = db.prepare(`update "session" set "createdAt" = ? where id = ?`);
    for (const row of sessions) {
      const createdAt = row["createdAt"];
      const id = row["id"];
      if (typeof id !== "string") throw new Error(`not a session id: ${String(id)}`);
      if (typeof createdAt === "number") update.run(createdAt - ms, id);
      else if (typeof createdAt === "string")
        update.run(new Date(new Date(createdAt).getTime() - ms).toISOString(), id);
      else throw new Error(`not a stored date: ${String(createdAt)}`);
    }
  } finally {
    db.close();
  }
}

function listSessions(auth: OpenedAuth["auth"], token: string): Promise<Response> {
  return auth.handler(
    new Request(`${AUTH_TEST_ORIGIN}/api/auth/list-sessions`, {
      headers: { authorization: `Bearer ${token}` },
    }),
  );
}

describe("GET /list-sessions", () => {
  it("lists sessions for a device that paired 2 days ago", async () => {
    opened = await bootTestAuth(dir);
    const { auth } = opened;
    const { token } = await pairedSession(auth);
    backdateSessions(TWO_DAYS_MS);
    const [stored] = authRows(dir, `select id, "createdAt" from "session"`);
    const createdAt = stored?.["createdAt"];
    if (typeof createdAt !== "string" && typeof createdAt !== "number")
      throw new Error(`not a stored date: ${String(createdAt)}`);
    expect(Date.now() - new Date(createdAt).getTime()).toBeGreaterThanOrEqual(TWO_DAYS_MS);

    const res = await listSessions(auth, token);
    expect(res.status).toBe(200);
    const body: unknown = await res.json();
    // `set-auth-token` is the signed cookie value (`<token>.<signature>`); the list holds the bare token.
    expect(body).toEqual([
      expect.objectContaining({ id: stored?.["id"], token: token.split(".")[0] }),
    ]);
  });
});
