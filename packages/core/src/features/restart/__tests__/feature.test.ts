/**
 * `GET`/`POST /api/server/restart` (install spec FR-29, W7) on a real server with the fake harness.
 * The exit is injected: no test stops or restarts a real process.
 */
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { RestartStatusResponseSchema } from "@pi-canopy/shared/devices/server-update";
import { RESTART_EXIT_CODE } from "@pi-canopy/shared/installs/install";
import { AckResponseSchema } from "@pi-canopy/shared/route";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveThreads } from "@/features/projects/live-work";
import { bootProjects, type ProjectsTestServer } from "@/features/projects/testing";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import {
  createRestartFeature,
  isSupervised,
  NOT_SUPERVISED_MESSAGE,
  restartSignalHandler,
} from "../feature";
import { createRestartTrigger } from "../restart-trigger";

let dir: string;
let repo: TempRepo;
let app: ProjectsTestServer;
let events: string[];
let shutdown: () => void;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-restart-route-");
  repo = await createTempRepo(join(dir, "work", "app"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  events = [];
  shutdown = () => events.push("shutdown");
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

async function boot({ supervised }: { supervised: boolean }) {
  const trigger = createRestartTrigger({ exit: (code) => events.push(`exit ${code}`) });
  trigger.attach(() => shutdown());
  app = await bootProjects({
    dir,
    more: ({ trees, registry }) => [
      createRestartFeature({
        runningThreads: () => liveThreads({ records: trees.parts().records, registry }),
        trigger,
        supervised,
      }),
    ],
  });
  return trigger;
}

describe("restart routes", () => {
  it("GET lists the live threads and whether the server is supervised", async () => {
    await boot({ supervised: false });
    const settings = app.settings.settings();
    settings.putGlobalSettings({ ...settings.globalSettings(), browseRoots: [join(dir, "work")] });
    const added = await app.call("POST", "/projects", { requestId: "p-1", path: repo.path });
    const projectId = ProjectResponseSchema.parse(added.json).project.id;
    app.fake.script([{ steps: [{ kind: "hold" }], usage: null }]);
    const tree = CreateTreeResponseSchema.parse(
      (
        await app.call("POST", "/roots", {
          requestId: "r-1",
          repoPath: repo.path,
          projectId,
          message: "Go",
        })
      ).json,
    ).tree;

    await vi.waitFor(async () => {
      const res = await app.call("GET", "/server/restart");
      expect(res.status).toBe(200);
      expect(RestartStatusResponseSchema.parse(res.json)).toMatchObject({
        runningThreads: [{ id: tree.id, rootId: tree.id, reason: "running" }],
        supervised: false,
      });
    });
  });

  it("GET with nothing running lists no threads", async () => {
    await boot({ supervised: true });
    const res = await app.call("GET", "/server/restart");
    expect(RestartStatusResponseSchema.parse(res.json)).toEqual({
      runningThreads: [],
      supervised: true,
    });
  });

  it("POST unsupervised is a 409 and does not restart", async () => {
    const trigger = await boot({ supervised: false });

    const res = await app.call("POST", "/server/restart", { requestId: "restart-1" });

    expect(res.status).toBe(409);
    expect(ApiErrorSchema.parse(res.json).error).toEqual({
      code: "conflict",
      message: NOT_SUPERVISED_MESSAGE,
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual([]);
    expect(trigger.requested()).toBe(false);
  });

  it("POST rejects a body without a requestId", async () => {
    await boot({ supervised: true });
    expect((await app.call("POST", "/server/restart", {})).status).toBe(400);
  });

  it("POST supervised acks, then runs the shutdown once; a second POST is a no-op ack", async () => {
    const trigger = await boot({ supervised: true });

    const first = await app.call("POST", "/server/restart", { requestId: "restart-1" });
    expect(AckResponseSchema.parse(first.json)).toEqual({ ok: true });
    await vi.waitFor(() => expect(events).toEqual(["shutdown"]));

    const second = await app.call("POST", "/server/restart", { requestId: "restart-2" });
    expect(second.status).toBe(200);
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(["shutdown"]);

    trigger.shuttingDown();
    trigger.afterClose();
    expect(events).toEqual(["shutdown", `exit ${RESTART_EXIT_CODE}`]);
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
    const trigger = createRestartTrigger({ exit: (code) => events.push(`exit ${code}`) });
    trigger.attach(() => events.push("shutdown"));
    const log = {
      info: vi.fn<(...args: unknown[]) => void>(),
      warn: vi.fn<(...args: unknown[]) => void>(),
    };
    return { trigger, log, handle: restartSignalHandler({ trigger, log, supervised }) };
  }

  beforeEach(async () => {
    // These tests boot no server; give afterEach one to close.
    await boot({ supervised: true });
    events = [];
  });

  it("restarts when supervised", () => {
    const { trigger, handle } = setup(true);
    handle();
    expect(events).toEqual(["shutdown"]);
    expect(trigger.requested()).toBe(true);
  });

  it("only logs when not supervised", () => {
    const { trigger, log, handle } = setup(false);
    handle();
    expect(events).toEqual([]);
    expect(trigger.requested()).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(
      "SIGUSR2: not restarting, no recipe would start this server again",
    );
  });
});
