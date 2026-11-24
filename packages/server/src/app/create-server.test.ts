import { Agent, type IncomingMessage, request } from "node:http";
import { createServer as createNetServer, type Socket } from "node:net";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { ListModelsResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "./create-server";
import type { ServerFeature } from "./feature";
import { bootTestServer, pair, TEST_ORIGIN, writeJson } from "./testing";

let dir: string;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-server-"));
});

afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await rm(dir, { recursive: true, force: true });
});

async function boot(input: Omit<Parameters<typeof bootTestServer>[0], "dir"> = {}) {
  const server = await bootTestServer({ dir, ...input });
  open.push(server);
  return server;
}

function tcpHandles(): number {
  return process
    .getActiveResourcesInfo()
    .filter((name) => name === "TCPServerWrap" || name === "TCPSocketWrap").length;
}

describe("boot and shutdown", () => {
  it("listens, serves, closes with no TCP handles left, and reopens the same data dir", async () => {
    const before = tcpHandles();
    const first = await boot({ port: 0 });
    const { port } = await first.listen();
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(res.status).toBe(200);
    // A keep-alive connection is still open here; close() must end it.
    await first.close();
    await first.close();
    // fetch's pooled client socket sees the server's FIN a few ticks later.
    await expect.poll(tcpHandles, { timeout: 2000, interval: 20 }).toBe(before);

    const second = await boot({ port: 0 });
    expect(second.owner).toBe(first.owner);
  });

  it("close() ends a keep-alive connection whose response is still streaming", async () => {
    // A response that never ends, like a live run stream.
    const endless: ServerFeature = {
      name: "endless",
      routes: ({ api }) => {
        api.get("/endless", () => {
          const body = new ReadableStream<Uint8Array>({
            start: (controller) => controller.enqueue(new TextEncoder().encode("data: 1\n\n")),
          });
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        });
      },
    };
    const server = await boot({ port: 0, features: [endless] });
    const { port } = await server.listen();
    const { token } = await pair(server);
    const agent = new Agent({ keepAlive: true });
    const req = request({
      host: "127.0.0.1",
      port,
      agent,
      path: "/api/endless",
      headers: { authorization: `Bearer ${token}` },
    });
    req.on("error", () => {});
    const responded = new Promise<IncomingMessage>((resolve) => req.once("response", resolve));
    req.end();
    const res = await responded;
    expect(res.statusCode).toBe(200);
    res.on("error", () => {});
    res.resume();
    // The connection is active, not idle: `http.Server.close()` alone waits for the response forever.

    const started = Date.now();
    const timedOut = Symbol("timed out");
    let timer: NodeJS.Timeout | undefined;
    const result = await Promise.race([
      server.close(),
      new Promise<typeof timedOut>((resolve) => {
        timer = setTimeout(() => resolve(timedOut), 1000);
      }),
    ]);
    clearTimeout(timer);
    agent.destroy();
    expect(result).not.toBe(timedOut);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  /** Resolves to `timedOut` if `promise` takes longer than `ms`. */
  const timedOut = Symbol("timed out");
  async function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof timedOut> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<typeof timedOut>((resolve) => {
          timer = setTimeout(() => resolve(timedOut), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** A feature that upgrades every request to a raw socket it holds until its `close` ends it, as the WS feature does. */
  function upgradeHolder(): ServerFeature & { readonly held: Set<Socket> } {
    const held = new Set<Socket>();
    return {
      name: "upgrade-holder",
      held,
      listening: ({ server }) => {
        server.on("upgrade", (_req, socket: Socket) => {
          socket.write(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\n",
          );
          held.add(socket);
        });
      },
      close: () => {
        for (const socket of held) socket.destroy();
      },
    };
  }

  async function openUpgraded(port: number): Promise<Socket> {
    const req = request({
      host: "127.0.0.1",
      port,
      path: "/upgrade",
      headers: { connection: "Upgrade", upgrade: "test" },
    });
    const upgraded = new Promise<Socket>((resolve) =>
      req.once("upgrade", (_res, socket: Socket) => resolve(socket)),
    );
    req.end();
    const socket = await upgraded;
    socket.on("error", () => {});
    return socket;
  }

  it("close() resolves while a feature holds an upgraded socket that its own close ends", async () => {
    const holder = upgradeHolder();
    const server = await boot({ port: 0, features: [holder] });
    const { port } = await server.listen();
    const client = await openUpgraded(port);
    expect(holder.held.size).toBe(1);
    // `http.Server.close()` waits for upgraded sockets, and `closeAllConnections()` skips them,
    // so close() must run feature close hooks before it waits for the HTTP server.
    const started = Date.now();
    expect(await within(server.close(), 1000)).not.toBe(timedOut);
    expect(Date.now() - started).toBeLessThan(1000);
    client.destroy();
  });

  it("close() still closes HTTP, the Harness and auth when a feature close throws", async () => {
    const holder = upgradeHolder();
    const throwing: ServerFeature = {
      name: "throwing",
      close: () => {
        throw new Error("feature close failed");
      },
    };
    // Reverse order: `throwing` closes first, then `holder` must still run.
    const server = await boot({ port: 0, features: [holder, throwing] });
    const { port } = await server.listen();
    const client = await openUpgraded(port);

    const closing = server.close();
    await expect(within(closing, 1000)).rejects.toThrow("feature close failed");
    client.destroy();

    // The Harness is closed: `resume()` throws after close.
    expect(() => server.harness.resume()).toThrow("Session is closed");
    // Auth's SQLite handle is closed: a session lookup fails.
    await expect(server.auth.api.getSession({ headers: new Headers() })).rejects.toThrow(
      "database is not open",
    );
    // The port is free again.
    const probe = createNetServer();
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", () => resolve());
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    open.splice(open.indexOf(server), 1);
  });

  it("close() reports every failing feature close in one AggregateError", async () => {
    const throwing = (name: string): ServerFeature => ({
      name,
      close: () => {
        throw new Error(`${name} failed`);
      },
    });
    const server = await boot({ features: [throwing("a"), throwing("b")] });
    const error: unknown = await server.close().then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AggregateError);
    if (!(error instanceof AggregateError)) throw new Error("not an AggregateError");
    expect(error.errors.map((each: unknown) => String(each))).toEqual([
      "Error: b failed",
      "Error: a failed",
    ]);
    expect(() => server.harness.resume()).toThrow("Session is closed");
    open.splice(open.indexOf(server), 1);
  });

  const SQLITE_FILES = [
    "auth.sqlite",
    "harness.sqlite",
    "harness.sqlite-wal",
    "harness.sqlite-shm",
  ] as const;

  /** Mode bits of every `*.sqlite*` file in the data dir, after checking the expected ones exist. */
  async function sqliteModes(): Promise<{ modes: Record<string, number>; files: string[] }> {
    const dataDir = join(dir, "data");
    const files = (await readdir(dataDir)).filter((name) => name.includes(".sqlite"));
    expect(files).toEqual(expect.arrayContaining([...SQLITE_FILES]));
    const modes = Object.fromEntries(
      await Promise.all(
        files.map(async (name) => [name, (await stat(join(dataDir, name))).mode & 0o777] as const),
      ),
    );
    return { modes, files };
  }

  it("creates every SQLite file (database, -wal, -shm) owner-only", async () => {
    const server = await boot();
    await pair(server);
    const { modes, files } = await sqliteModes();
    expect(modes).toEqual(Object.fromEntries(files.map((name) => [name, 0o600])));
  });

  it("makes SQLite files an older build left 0644 owner-only", async () => {
    const dataDir = join(dir, "data");
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    for (const name of SQLITE_FILES) {
      await writeFile(join(dataDir, name), "");
      await chmod(join(dataDir, name), 0o644);
    }
    const server = await boot();
    await pair(server);
    const { modes, files } = await sqliteModes();
    expect(modes).toEqual(Object.fromEntries(files.map((name) => [name, 0o600])));
  });

  it("refuses a feature listed before one it requires", async () => {
    const a: ServerFeature = { name: "a" };
    const b: ServerFeature = { name: "b", requires: ["a"] };
    await expect(boot({ features: [b, a] })).rejects.toThrow(
      "server feature b requires a, so list a before b",
    );
    await expect(boot({ features: [b] })).rejects.toThrow(
      "server feature b requires a, which is not in the feature list",
    );
  });

  it("boots a feature listed after the ones it requires", async () => {
    const ran: string[] = [];
    const feature = (name: string, requires?: string[]): ServerFeature => ({
      name,
      ...(requires === undefined ? {} : { requires }),
      routes: () => {
        ran.push(name);
      },
    });
    await boot({ features: [feature("a"), feature("b", ["a"])] });
    expect(ran).toEqual(["a", "b"]);
  });

  it("refuses two features that both provide the harness env", async () => {
    const withEnv = (name: string): ServerFeature => ({
      name,
      harness: () => ({ env: () => undefined }),
    });
    await expect(boot({ features: [withEnv("a"), withEnv("b")] })).rejects.toThrow(
      "more than one feature provides the harness env: a, b",
    );
  });
});

describe("GET /api/models", () => {
  it("lists models of providers with credentials in auth.json only", async () => {
    const [first] = getBuiltinModels("anthropic");
    if (first === undefined) throw new Error("pi-ai has no anthropic models");
    await writeJson(join(dir, "pi-agent", "auth.json"), {
      anthropic: { type: "api_key", key: "sk-test-not-real" },
    });
    await writeJson(join(dir, "pi-agent", "settings.json"), {
      defaultProvider: "anthropic",
      defaultModel: first.id,
    });
    const server = await boot();
    const { token } = await pair(server);

    const res = await server.app.request(`${TEST_ORIGIN}/api/models`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = ListModelsResponseSchema.parse(await res.json());
    expect(body.models.length).toBe(getBuiltinModels("anthropic").length);
    expect(new Set(body.models.map((model) => model.provider))).toEqual(new Set(["anthropic"]));
    expect(body.defaultModel).toEqual({ provider: "anthropic", id: first.id });
  });

  it("is empty with no credentials, and the default model is null", async () => {
    await writeJson(join(dir, "pi-agent", "settings.json"), {
      defaultProvider: "anthropic",
      defaultModel: "claude-opus-5-5",
    });
    const server = await boot();
    const { token } = await pair(server);
    const res = await server.app.request(`${TEST_ORIGIN}/api/models`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(ListModelsResponseSchema.parse(await res.json())).toEqual({
      models: [],
      defaultModel: null,
    });
  });
});
