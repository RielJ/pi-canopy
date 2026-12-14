/**
 * The preview manager with real processes: the command is a tiny Node HTTP server, so start,
 * ready, exit, stop and refresh run the code paths a `pnpm dev` takes.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PreviewCommand } from "@pi-canopy/shared/previews/preview";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPreviewManager,
  type GatewayHandle,
  type PreviewGateway,
  type PreviewManager,
  PreviewRefused,
  type PreviewSources,
} from "./preview-manager";

/** Writes its pid and the port it got, then serves "hi <PORT env>" until stopped. */
const SERVER = `
const http = require("node:http");
const fs = require("node:fs");
const port = Number(process.argv[2] ?? process.env.PORT);
fs.writeFileSync("pid", String(process.pid));
http.createServer((_req, res) => res.end("hi " + process.env.PORT + " " + process.env.HOST)).listen(port, "127.0.0.1");
`;

const node = JSON.stringify(process.execPath);
let dir: string;
let manager: PreviewManager | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-preview-"));
  await writeFile(join(dir, "server.js"), SERVER);
});

afterEach(async () => {
  await manager?.close();
  manager = undefined;
  await rm(dir, { recursive: true, force: true });
});

type FakeGateway = PreviewGateway & {
  opened: number[];
  targets: (number | null)[];
  closed: number[];
  requests: (() => void)[];
};

function fakeGateway(): FakeGateway {
  const gateway: FakeGateway = {
    opened: [],
    targets: [],
    closed: [],
    requests: [],
    async open({ proxyPort, onRequest }): Promise<GatewayHandle> {
      gateway.opened.push(proxyPort);
      gateway.requests.push(onRequest);
      return {
        url: `https://box.tail.ts.net:${proxyPort}/`,
        setTarget: (port) => gateway.targets.push(port),
        close: async () => {
          gateway.closed.push(proxyPort);
        },
      };
    },
  };
  return gateway;
}

const worktree = (): PreviewSources => ({
  prepare: async () => ({ cwd: dir, source: { kind: "worktree", path: dir } }),
});

function boot(options: Partial<Parameters<typeof createPreviewManager>[0]> = {}): {
  manager: PreviewManager;
  gateway: FakeGateway;
} {
  const gateway = fakeGateway();
  manager = createPreviewManager({
    sources: worktree(),
    gateway,
    ports: { from: 47431, to: 47438 },
    stopGraceMs: 1000,
    ...options,
  });
  return { manager, gateway };
}

const entry = (name: string, command: string): PreviewCommand => ({ name, command });

function get(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path: "/" }, (res) => {
      let body = "";
      res.on("data", (chunk: Buffer) => (body += chunk.toString()));
      res.on("end", () => resolve(body));
    })
      .on("error", reject)
      .end();
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const lastTarget = (gateway: FakeGateway): number => {
  const target = gateway.targets.at(-1);
  if (typeof target !== "number") throw new Error(`no target: ${String(target)}`);
  return target;
};

describe("createPreviewManager", () => {
  it("runs the command on a fresh port, reports ready, and returns it again on a second start", async () => {
    const { manager, gateway } = boot();
    const started = await manager.start("t1", entry("dev", `${node} server.js {port}`));
    expect(started).toMatchObject({
      threadId: "t1",
      name: "dev",
      state: "preparing",
      url: "https://box.tail.ts.net:47431/",
      localUrl: "http://127.0.0.1:47431/",
    });
    await vi.waitFor(() => expect(manager.get(started.id)?.state).toBe("ready"), {
      timeout: 10_000,
    });
    const appPort = lastTarget(gateway);
    expect(await get(appPort)).toBe(`hi ${appPort} 127.0.0.1`);
    expect(manager.get(started.id)?.source).toEqual({ kind: "worktree", path: dir });
    const again = await manager.start("t1", entry("DEV", `${node} server.js {port}`));
    expect(again.id).toBe(started.id);
    expect(gateway.opened).toEqual([47431]);
    expect(manager.list("t1").map((each) => each.id)).toEqual([started.id]);
    expect(manager.log(started.id)?.some((line) => line.includes(`server.js ${appPort}`))).toBe(
      true,
    );
  });

  it("stops the command's whole process group and frees the port", async () => {
    // The shell starts the server as a child, so stopping the shell alone would leave it.
    const { manager, gateway } = boot();
    const started = await manager.start("t1", entry("dev", `${node} server.js & wait`));
    await vi.waitFor(() => expect(manager.get(started.id)?.state).toBe("ready"), {
      timeout: 10_000,
    });
    const pid = Number(await readFile(join(dir, "pid"), "utf8"));
    expect(alive(pid)).toBe(true);
    const stopped = await manager.stop(started.id);
    expect(stopped?.state).toBe("stopped");
    expect(alive(pid)).toBe(false);
    expect(gateway.closed).toEqual([47431]);
    // The port is free again.
    const next = await manager.start("t2", entry("dev", `${node} server.js`));
    expect(next.localUrl).toBe("http://127.0.0.1:47431/");
  });

  it("fails a command that exits non-zero and keeps its output", async () => {
    const { manager, gateway } = boot();
    const started = await manager.start("t1", entry("dev", "echo boom >&2; exit 3"));
    await vi.waitFor(() => expect(manager.get(started.id)?.state).toBe("failed"), {
      timeout: 10_000,
    });
    expect(manager.get(started.id)).toMatchObject({
      error: "Exited with code 3",
      exit: { code: 3, signal: null },
    });
    expect(manager.log(started.id)).toContain("boom");
    await vi.waitFor(() => expect(gateway.closed).toEqual([47431]));
  });

  it("fails and stops a command that never answers", async () => {
    const { manager } = boot({ readyTimeoutMs: 600 });
    const started = await manager.start("t1", entry("dev", "echo $$ > pid; exec sleep 30"));
    await vi.waitFor(() => expect(manager.get(started.id)?.state).toBe("failed"), {
      timeout: 10_000,
    });
    expect(manager.get(started.id)?.error).toMatch(/^Nothing answered on port \d+ within 1 s/);
    const pid = Number(await readFile(join(dir, "pid"), "utf8"));
    await vi.waitFor(() => expect(alive(pid)).toBe(false));
  });

  it("refuses a start when every port in the range is held", async () => {
    const { manager } = boot({ ports: { from: 47441, to: 47441 } });
    await manager.start("t1", entry("dev", `${node} server.js`));
    await expect(manager.start("t1", entry("web", `${node} server.js`))).rejects.toEqual(
      new PreviewRefused("ports_full", "All 1 preview ports are in use; stop one first"),
    );
  });

  it("fails with the source's reason when the source cannot be prepared", async () => {
    const { manager, gateway } = boot({
      sources: {
        prepare: async () => {
          throw new Error("This thread has no worktree yet");
        },
      },
    });
    const started = await manager.start("t1", entry("dev", `${node} server.js`));
    await vi.waitFor(() =>
      expect(manager.get(started.id)).toMatchObject({
        state: "failed",
        error: "This thread has no worktree yet",
      }),
    );
    expect(gateway.closed).toEqual([47431]);
  });

  it("restarts on refresh with the same proxy port and a new app port", async () => {
    const { manager, gateway } = boot();
    const started = await manager.start("t1", entry("dev", `${node} server.js {port}`));
    await vi.waitFor(() => expect(manager.get(started.id)?.state).toBe("ready"), {
      timeout: 10_000,
    });
    const first = lastTarget(gateway);
    const firstPid = Number(await readFile(join(dir, "pid"), "utf8"));
    await manager.refresh(started.id);
    await vi.waitFor(() => expect(manager.get(started.id)?.state).toBe("ready"), {
      timeout: 10_000,
    });
    expect(alive(firstPid)).toBe(false);
    const second = lastTarget(gateway);
    expect(await get(second)).toBe(`hi ${second} 127.0.0.1`);
    expect(gateway.opened).toEqual([47431]);
    expect(gateway.closed).toEqual([]);
    expect(first).toBeTypeOf("number");
  });

  it("adds the thread's process environment to the command", async () => {
    const { manager } = boot({ processEnv: (threadId) => ({ PREVIEW_TAG: `tag-${threadId}` }) });
    const started = await manager.start("t9", entry("dev", "echo $PREVIEW_TAG; exit 4"));
    await vi.waitFor(() => expect(manager.get(started.id)?.state).toBe("failed"), {
      timeout: 10_000,
    });
    expect(manager.log(started.id)).toContain("tag-t9");
  });

  it("stops a ready preview after the idle time without a request", async () => {
    let clock = 1_000_000;
    const { manager, gateway } = boot({ idleMs: 60_000, now: () => clock });
    const started = await manager.start("t1", entry("dev", `${node} server.js`));
    await vi.waitFor(() => expect(manager.get(started.id)?.state).toBe("ready"), {
      timeout: 10_000,
    });
    clock += 50_000;
    gateway.requests[0]?.();
    clock += 50_000;
    await manager.sweepIdle();
    expect(manager.get(started.id)?.state).toBe("ready");
    clock += 10_000;
    await manager.sweepIdle();
    expect(manager.get(started.id)?.state).toBe("stopped");
    expect(manager.log(started.id)).toContain("[pi-canopy] Stopped after 1 min without a request");
  });
});

/** Like SERVER, and appends its pid to "pids": the tests below count every process started. */
const COUNTED = `
const http = require("node:http");
const fs = require("node:fs");
fs.appendFileSync("pids", process.pid + "\\n");
http.createServer((_req, res) => res.end("hi")).listen(Number(process.argv[2]), "127.0.0.1");
`;

async function livePids(): Promise<number[]> {
  const text = await readFile(join(dir, "pids"), "utf8").catch(() => "");
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map(Number)
    .filter(alive);
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("createPreviewManager: calls that overlap", { timeout: 30_000 }, () => {
  const counted = () => entry("dev", `${node} counted.js {port}`);
  const untilReady = (manager: PreviewManager, id: string) =>
    vi.waitFor(() => expect(manager.get(id)?.state).toBe("ready"), { timeout: 10_000 });

  beforeEach(async () => {
    await writeFile(join(dir, "counted.js"), COUNTED);
  });

  it("two starts of one command at once make one preview and one process", async () => {
    const { manager, gateway } = boot();
    const [a, b] = await Promise.all([
      manager.start("t1", counted()),
      manager.start("t1", counted()),
    ]);
    expect(b.id).toBe(a.id);
    await untilReady(manager, a.id);
    expect(manager.list("t1")).toHaveLength(1);
    expect(gateway.opened).toEqual([47431]);
    expect(await livePids()).toHaveLength(1);
  });

  it("a stop during a refresh leaves the preview stopped with no process", async () => {
    const { manager, gateway } = boot();
    const started = await manager.start("t1", counted());
    await untilReady(manager, started.id);
    await Promise.all([manager.refresh(started.id), manager.stop(started.id)]);
    // Long enough for a wrongly restarted command to spawn.
    await settle(800);
    expect(manager.get(started.id)?.state).toBe("stopped");
    expect(gateway.closed).toEqual([47431]);
    expect(await livePids()).toEqual([]);
  });

  it("two refreshes at once leave one process, and stop ends it", async () => {
    const { manager } = boot();
    const started = await manager.start("t1", counted());
    await untilReady(manager, started.id);
    await Promise.all([manager.refresh(started.id), manager.refresh(started.id)]);
    await untilReady(manager, started.id);
    await vi.waitFor(async () => expect(await livePids()).toHaveLength(1), { timeout: 5000 });
    await manager.stop(started.id);
    expect(await livePids()).toEqual([]);
  });

  it("a refresh while the port opens still starts one process", async () => {
    const { manager, gateway } = boot();
    const open = gateway.open.bind(gateway);
    let opening: (() => void) | undefined;
    gateway.open = async (input) => {
      await new Promise<void>((resolve) => {
        opening = resolve;
      });
      return open(input);
    };
    const start = manager.start("t1", counted());
    await vi.waitFor(() => expect(opening).toBeDefined());
    const [early] = manager.list("t1");
    if (early === undefined) throw new Error("the preview is not listed yet");
    await manager.refresh(early.id);
    opening?.();
    const started = await start;
    await untilReady(manager, started.id);
    expect(await livePids()).toHaveLength(1);
  });
});
