import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "../create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "../testing";

describe("a booted core server", () => {
  let dir: string;
  let server: CanopyServer;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "core-boot-"));
    server = await bootTestServer({ dir });
  });
  afterEach(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("answers /healthz without a session", async () => {
    const res = await server.app.request(`${TEST_ORIGIN}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
  });

  it("refuses an /api request without a session", async () => {
    const res = await server.app.request(`${TEST_ORIGIN}/api/nope`);
    expect(res.status).toBe(401);
    expect(ApiErrorSchema.parse(await res.json()).error.code).toBe("unauthorized");
  });

  it("signs a device in with a pairing link, then answers 404 for an unknown /api path", async () => {
    const { cookie } = await pair(server);
    const res = await server.app.request(`${TEST_ORIGIN}/api/nope`, { headers: { cookie } });
    expect(res.status).toBe(404);
    expect(ApiErrorSchema.parse(await res.json()).error.code).toBe("not_found");
  });

  it("refuses a change from a page of another origin, even with the session cookie", async () => {
    const { cookie } = await pair(server);
    const status = async (method: string, origin?: string) =>
      (
        await server.app.request(`${TEST_ORIGIN}/api/nope`, {
          method,
          headers: { cookie, ...(origin === undefined ? {} : { origin }) },
        })
      ).status;
    const preview = "http://127.0.0.1:7431";
    expect(await status("POST", preview)).toBe(403);
    expect(await status("DELETE", "null")).toBe(403);
    // A read's answer cannot be read across origins, and past the check `/nope` is a plain 404.
    expect(await status("GET", preview)).toBe(404);
    expect(await status("POST", TEST_ORIGIN)).toBe(404);
    expect(await status("POST")).toBe(404);
  });

  it("answers a deferred route with 501 not_built once signed in", async () => {
    const { cookie } = await pair(server);
    const res = await server.app.request(`${TEST_ORIGIN}/api/roots/r1/metrics`, {
      headers: { cookie },
    });
    expect(res.status).toBe(501);
    expect(ApiErrorSchema.parse(await res.json()).error.code).toBe("not_built");
  });

  it("opens canopy.sqlite with every migration applied", () => {
    const tables = server.store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row["name"]);
    expect(tables).toEqual(
      expect.arrayContaining(["schema_migrations", "trees", "threads", "worktrees", "grafts"]),
    );
  });

  it("listens on a free loopback port and serves /healthz over HTTP", async () => {
    const listening = await bootTestServer({ dir: join(dir, "listen"), port: 0 });
    try {
      const { port } = await listening.listen();
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(res.status).toBe(200);
    } finally {
      await listening.close();
    }
  });
});
