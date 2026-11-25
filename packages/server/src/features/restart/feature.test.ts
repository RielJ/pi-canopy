/** `GET`/`POST /api/server/restart` (install spec FR-29, W7) on a real server with a temp dir. */
import { AckResponseSchema, ApiErrorSchema } from "@pi-canopy/shared/api/endpoints";
import { RESTART_EXIT_CODE, RestartStatusResponseSchema } from "@pi-canopy/shared/installs/install";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import {
  createRestartFeature,
  isSupervised,
  NOT_SUPERVISED_MESSAGE,
  restartSignalHandler,
} from "./feature";
import { createRestartTrigger } from "./restart-trigger";

let dir: string;
let server: CanopyServer | undefined;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-restart-route-");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeDir(dir);
});

const RUNNING: LiveThreadRef[] = [{ id: "4", rootId: "1", title: "Build it", reason: "running" }];

async function call(
  method: "GET" | "POST",
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  if (server === undefined) throw new Error("no server");
  const { token } = await pair(server);
  const res = await server.app.request(`${TEST_ORIGIN}/api/server/restart`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: await res.json() };
}

describe("restart routes", () => {
  it("GET lists the running threads and whether the server is supervised", async () => {
    const restart = createRestartFeature({
      runningThreads: () => RUNNING,
      trigger: createRestartTrigger({ exit: () => {} }),
      supervised: false,
    });
    server = await bootTestServer({ dir, features: [modelsFeature, restart] });
    const res = await call("GET");
    expect(res.status).toBe(200);
    expect(RestartStatusResponseSchema.parse(res.json)).toEqual({
      runningThreads: RUNNING,
      supervised: false,
    });
  });

  it("POST unsupervised is a 409 and does not restart", async () => {
    const trigger = createRestartTrigger({ exit: () => {} });
    const shutdown = vi.fn<() => void>();
    trigger.attach(shutdown);
    const restart = createRestartFeature({ runningThreads: () => [], trigger, supervised: false });
    server = await bootTestServer({ dir, features: [modelsFeature, restart] });
    const res = await call("POST", { requestId: "restart-1" });
    expect(res.status).toBe(409);
    expect(ApiErrorSchema.parse(res.json).error).toEqual({
      code: "conflict",
      message: NOT_SUPERVISED_MESSAGE,
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(shutdown).not.toHaveBeenCalled();
    expect(trigger.requested()).toBe(false);
  });

  it("POST rejects a body without a requestId", async () => {
    const restart = createRestartFeature({
      runningThreads: () => [],
      trigger: createRestartTrigger({ exit: () => {} }),
      supervised: true,
    });
    server = await bootTestServer({ dir, features: [modelsFeature, restart] });
    expect((await call("POST", {})).status).toBe(400);
  });

  it("a second POST while the restart is under way is a no-op ack", async () => {
    const trigger = createRestartTrigger({ exit: () => {} });
    const shutdown = vi.fn<() => void>();
    trigger.attach(shutdown);
    const restart = createRestartFeature({ runningThreads: () => [], trigger, supervised: true });
    server = await bootTestServer({ dir, features: [modelsFeature, restart] });
    const first = await call("POST", { requestId: "restart-1" });
    expect(AckResponseSchema.parse(first.json)).toEqual({ ok: true });
    await vi.waitFor(() => expect(shutdown).toHaveBeenCalledTimes(1));
    const second = await call("POST", { requestId: "restart-2" });
    expect(second.status).toBe(200);
    expect(AckResponseSchema.parse(second.json)).toEqual({ ok: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it("POST supervised over a socket acks, then closes the server, then exits 75", async () => {
    const events: string[] = [];
    const trigger = createRestartTrigger({ exit: (code) => events.push(`exit ${code}`) });
    const restart = createRestartFeature({ runningThreads: () => [], trigger, supervised: true });
    const booted = await bootTestServer({ dir, port: 0, features: [modelsFeature, restart] });
    server = booted;
    // What runServer's closeWithGrace handler does, minus the signal listeners.
    trigger.attach(() => {
      events.push("shutdown");
      trigger.shuttingDown();
      void booted.close().then(() => {
        events.push("closed");
        trigger.afterClose();
      });
    });
    const { port } = await booted.listen();
    const { token } = await pair(booted);

    const res = await fetch(`http://127.0.0.1:${port}/api/server/restart`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ requestId: "restart-1" }),
    });
    expect(res.status).toBe(200);
    expect(AckResponseSchema.parse(await res.json())).toEqual({ ok: true });
    await vi.waitFor(() =>
      expect(events).toEqual(["shutdown", "closed", `exit ${RESTART_EXIT_CODE}`]),
    );
  });
});

describe("isSupervised", () => {
  it("is true only for PI_CANOPY_SUPERVISED=1", () => {
    expect(isSupervised({ PI_CANOPY_SUPERVISED: "1" })).toBe(true);
    expect(isSupervised({ PI_CANOPY_SUPERVISED: "0" })).toBe(false);
    expect(isSupervised({})).toBe(false);
  });
});

describe("restartSignalHandler (SIGUSR2)", () => {
  function setup(supervised: boolean) {
    const events: string[] = [];
    const trigger = createRestartTrigger({ exit: (code) => events.push(`exit ${code}`) });
    trigger.attach(() => events.push("shutdown"));
    const log = {
      info: vi.fn<(...args: unknown[]) => void>(),
      warn: vi.fn<(...args: unknown[]) => void>(),
    };
    return { events, trigger, log, handle: restartSignalHandler({ trigger, log, supervised }) };
  }

  it("restarts when supervised", () => {
    const { events, trigger, handle } = setup(true);
    handle();
    expect(events).toEqual(["shutdown"]);
    expect(trigger.requested()).toBe(true);
  });

  it("only logs when not supervised", () => {
    const { events, trigger, log, handle } = setup(false);
    handle();
    expect(events).toEqual([]);
    expect(trigger.requested()).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(
      "SIGUSR2: not restarting, no recipe would start this server again",
    );
  });
});
