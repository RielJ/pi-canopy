/**
 * Real host processes against a throwaway agent dir (never `~/.pi`) with the scripted model as a
 * user extension, so sessions run offline.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostCodeId } from "@pi-canopy/host/protocol/host-code";
import { HostRecord, hostRecordPath } from "@pi-canopy/host/protocol/host-record";
import type { SessionEvent } from "@pi-canopy/host/protocol/messages";
import type { ReleaseChoice } from "@pi-canopy/host/protocol/release";
import { afterEach, describe, expect, it } from "vitest";
import type { HostConnection } from "../host-client";
import { HostManager, type HostLostReason, type Placement } from "../host-manager";
import { snapshotsDir } from "../release-snapshot";
import { readHostRecords } from "../supervisor";

const HOST_FILE = (path: string) =>
  fileURLToPath(new URL(path, import.meta.resolve("@pi-canopy/host/protocol/host-launch")));
const SCRIPTED_EXTENSION = HOST_FILE("../testing/scripted-extension.ts");
const BUNDLED_SDK = HOST_FILE("../../../node_modules/@earendil-works/pi-coding-agent");
const SCRIPTED_MODEL = { provider: "scripted", modelId: "s1" };
const silent = { info: () => {}, warn: () => {}, error: () => {} };

interface Fixture {
  root: string;
  dataDir: string;
  agentDir: string;
  events: SessionEvent[];
  lost: Array<{ hostId: string; reason: HostLostReason; sessionKeys: string[] }>;
  release: { current: ReleaseChoice };
  manager(options?: {
    readonly emptyHostMs?: number;
    readonly hostCode?: () => Promise<string>;
  }): HostManager;
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function fixture(): Fixture {
  // Short root: socket paths must stay under 104 bytes.
  const root = mkdtempSync(join(tmpdir(), "hm-"));
  const agentDir = join(root, "agent");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  writeFileSync(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  const events: SessionEvent[] = [];
  const lost: Fixture["lost"] = [];
  const release: Fixture["release"] = {
    current: { source: "bundled", version: "1.10.0", reason: "no-install", note: "" },
  };
  const dataDir = join(root, "data");
  const managers: HostManager[] = [];
  cleanups.push(async () => {
    await managers.at(-1)?.shutdownAll({ graceful: false });
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    dataDir,
    agentDir,
    events,
    lost,
    release,
    manager(options) {
      const manager = new HostManager({
        ...options,
        dataDir,
        logsDir: join(root, "logs"),
        log: silent,
        agentDir,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PI_CODING_AGENT_DIR: agentDir,
          PI_OFFLINE: "1",
        },
        resolveRelease: () => release.current,
        bind: (connection: HostConnection) => {
          connection.onNotification("session.event", (event) => events.push(event));
          connection.onNotification("session.status", () => {});
        },
        onHostLost: (record: HostRecord, reason, sessionKeys) =>
          lost.push({ hostId: record.hostId, reason, sessionKeys }),
      });
      managers.push(manager);
      return manager;
    },
  };
}

async function waitFor<T>(
  what: string,
  probe: () => T | undefined,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`no ${what} within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function openSession(
  f: Fixture,
  manager: HostManager,
  sessionKey: string,
  placement: Placement = "shared",
) {
  const host = await manager.acquire(placement, sessionKey);
  const cwd = join(f.root, "work");
  mkdirSync(cwd, { recursive: true });
  await host.connection.request("session.open", {
    sessionKey,
    requestId: `${sessionKey}-open`,
    role: "node",
    cwd,
    sessionDir: join(f.root, "sessions"),
    model: SCRIPTED_MODEL,
  });
  return host;
}

describe("HostManager", () => {
  it("reattaches a new manager to a running host and replays its events", async () => {
    const f = fixture();
    const first = f.manager();
    await first.start();
    const host = await openSession(f, first, "node:a");
    await host.connection.request("session.prompt", {
      sessionKey: "node:a",
      requestId: "p1",
      text: "hi",
    });
    await waitFor("agent_end", () => f.events.find((e) => e.event.type === "agent_end"));
    const live = f.events.filter((e) => e.sessionKey === "node:a");

    // Server restart: the old manager lets go, the host keeps running.
    first.detach();
    const second = f.manager();
    await second.start();
    const again = second.hostFor("node:a");
    expect(again?.hostId).toBe(host.hostId);
    expect(again?.hello.pid).toBe(host.hello.pid);
    const replay = await again!.connection.request("session.replay", {
      sessionKey: "node:a",
      sinceSeq: 0,
    });
    expect(replay.gap).toBeUndefined();
    expect(replay.events.map((e) => e.seq)).toEqual(live.map((e) => e.seq));
    expect(f.lost).toEqual([]);
  }, 90_000);

  it("fires onHostLost with the host's sessions when the host is killed", async () => {
    const f = fixture();
    const manager = f.manager();
    await manager.start();
    const host = await openSession(f, manager, "node:k");
    process.kill(host.hello.pid, "SIGKILL");
    await waitFor("host lost", () => f.lost[0]);
    expect(f.lost).toEqual([{ hostId: host.hostId, reason: "exited", sessionKeys: ["node:k"] }]);
    expect(manager.hostFor("node:k")).toBeUndefined();
    expect(readHostRecords(f.dataDir).records).toEqual([]);
  }, 90_000);

  it("keeps host classes apart, packs tree hosts, and drains on a pi update", async () => {
    const f = fixture();
    const manager = f.manager();
    await manager.start();
    const interactive = await openSession(f, manager, "node:head", "own");
    const tree = await openSession(f, manager, "node:1");
    expect(interactive.hostId).not.toBe(tree.hostId);
    expect(interactive.hostClass).toBe("interactive");
    expect(tree.hostClass).toBe("tree");
    expect((await manager.acquire("shared", "node:1")).hostId).toBe(tree.hostId);
    // A second tree session packs onto the same host (capacity 8).
    expect((await manager.acquire("shared", "node:1b")).hostId).toBe(tree.hostId);
    expect(tree.sessionCount).toBe(2);
    manager.releaseSession("node:1b");

    // `pi update`: a new installed release. Its SDK links to the bundled one, so it loads.
    const releaseDir = join(f.root, "release-1.10.1");
    const sdkLink = join(releaseDir, "node_modules", "@earendil-works", "pi-coding-agent");
    mkdirSync(dirname(sdkLink), { recursive: true });
    symlinkSync(BUNDLED_SDK, sdkLink);
    f.release.current = {
      source: "installed",
      version: "1.10.0",
      releaseDir,
      entry: join(sdkLink, "dist", "index.js"),
    };
    await manager.checkRelease();
    expect(tree.draining).toBe(true);
    expect(interactive.draining).toBe(true);

    // New sessions go to a new host on the snapshot; the drained one keeps its open session.
    const next = await openSession(f, manager, "node:2");
    expect(next.hostId).not.toBe(tree.hostId);
    expect(next.releaseDir).toBe(join(snapshotsDir(f.dataDir), "1.10.0"));
    expect(next.hello.pi.source).toBe("installed");

    // The drained host exits once its last session closes, and that is not a loss.
    await tree.connection.request("session.close", { sessionKey: "node:1", requestId: "c1" });
    manager.releaseSession("node:1");
    await waitFor("drained host gone", () =>
      manager.list().some((h) => h.hostId === tree.hostId) ? undefined : true,
    );
    expect(f.lost).toEqual([]);
    // The drained interactive host still serves its open session.
    expect(manager.hostFor("node:head")?.hostId).toBe(interactive.hostId);
  }, 120_000);

  it("keeps a session on a host with older code, and gives that host no other", async () => {
    const f = fixture();
    const first = f.manager({ hostCode: async () => "old" });
    await first.start();
    const old = await openSession(f, first, "node:a");
    expect(readHostRecords(f.dataDir).records[0]?.code).toBe("old");
    first.detach();

    // The server is updated, and restarts.
    const second = f.manager({ hostCode: async () => "new" });
    await second.start();
    const kept = second.hostFor("node:a");
    expect(kept?.hello.pid).toBe(old.hello.pid);
    expect(kept?.draining).toBe(true);
    const next = await openSession(f, second, "node:b");
    expect(next.hostId).not.toBe(old.hostId);
    expect(next.code).toBe("new");

    // The old host still runs its session's work, over another restart too.
    second.detach();
    const third = f.manager({ hostCode: async () => "new" });
    await third.start();
    expect(third.hostFor("node:b")?.draining).toBe(false);
    const host = third.hostFor("node:a");
    expect(host?.hello.pid).toBe(old.hello.pid);
    await host?.connection.request("session.prompt", {
      sessionKey: "node:a",
      requestId: "p1",
      text: "hi",
    });
    await waitFor("agent_end", () => f.events.find((e) => e.event.type === "agent_end"));

    // It sleeps: the old host exits, and the session wakes on the new one.
    await host?.connection.request("session.close", { sessionKey: "node:a", requestId: "c1" });
    third.releaseSession("node:a");
    await waitFor("old host gone", () =>
      third.list().some((h) => h.hostId === old.hostId) ? undefined : true,
    );
    expect((await third.acquire("shared", "node:a")).hostId).toBe(next.hostId);
    expect(f.lost).toEqual([]);
  }, 90_000);

  it("drains a host whose record names no code", async () => {
    const f = fixture();
    const first = f.manager();
    await first.start();
    const old = await openSession(f, first, "node:a");
    first.detach();
    const path = hostRecordPath(f.dataDir, old.hostId);
    const { code, ...before } = HostRecord.parse(JSON.parse(readFileSync(path, "utf8")));
    expect(code).toBe(await hostCodeId());
    writeFileSync(path, JSON.stringify(before));

    const second = f.manager();
    await second.start();
    expect(second.hostFor("node:a")?.draining).toBe(true);
    expect((await second.acquire("shared", "node:b")).hostId).not.toBe(old.hostId);
  }, 90_000);

  it("starts a new host once the host code is edited, without a restart", async () => {
    const f = fixture();
    let code = "one";
    const manager = f.manager({ hostCode: async () => code });
    await manager.start();
    const before = await openSession(f, manager, "node:a");
    expect((await manager.acquire("shared", "node:b")).hostId).toBe(before.hostId);
    code = "two";
    expect((await manager.acquire("shared", "node:c")).hostId).not.toBe(before.hostId);
    expect(manager.hostFor("node:a")?.hostId).toBe(before.hostId);
  }, 90_000);

  it("gives each own session a host no other session gets, also after a restart", async () => {
    const f = fixture();
    const first = f.manager();
    await first.start();
    const own = await openSession(f, first, "node:head", "own");
    first.detach();
    const manager = f.manager();
    await manager.start();
    const others = await Promise.all([
      manager.acquire("own", "node:head2"),
      manager.acquire("shared", "node:1"),
    ]);
    const ids = [own, ...others].map((host) => host.hostId);
    expect(new Set(ids).size).toBe(3);
    expect(manager.hostFor("node:head")?.hello.pid).toBe(own.hello.pid);
  }, 90_000);

  it("stops an own host with its session, and a shared one when it stays empty", async () => {
    const f = fixture();
    const manager = f.manager({ emptyHostMs: 300 });
    await manager.start();
    const own = await openSession(f, manager, "node:head", "own");
    const shared = await openSession(f, manager, "node:1");
    const close = async (sessionKey: string) => {
      const host = manager.hostFor(sessionKey);
      await host?.connection.request("session.close", { sessionKey, requestId: `${sessionKey}-c` });
      manager.releaseSession(sessionKey);
    };
    const exited = (pid: number) =>
      waitFor(`exit of ${pid}`, () => {
        try {
          process.kill(pid, 0);
          return undefined;
        } catch {
          return true;
        }
      });
    await close("node:head");
    await exited(own.hello.pid);

    await close("node:1");
    // Used again before it stops, so it stays.
    expect((await manager.acquire("shared", "node:2")).hostId).toBe(shared.hostId);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(shared.draining).toBe(false);
    manager.releaseSession("node:2");
    await exited(shared.hello.pid);
    expect(f.lost).toEqual([]);
    expect(manager.list()).toEqual([]);
  }, 90_000);

  it("stops an empty host the server before it left running", async () => {
    const f = fixture();
    const first = f.manager();
    await first.start();
    await first.acquire("shared", "node:never-opened");
    first.detach();
    const manager = f.manager({ emptyHostMs: 50 });
    await manager.start();
    expect(manager.list()).toHaveLength(1);
    await waitFor("no hosts", () => (manager.list().length === 0 ? true : undefined));
    expect(f.lost).toEqual([]);
  }, 90_000);
});
