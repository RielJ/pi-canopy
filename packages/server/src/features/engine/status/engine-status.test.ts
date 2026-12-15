/** A real host process against a throwaway agent dir (never `~/.pi`). */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLED_PI_VERSION, TESTED_PI_RANGE } from "@pi-canopy/host/protocol/versions";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HostManager } from "@/features/engine/hosts/host-manager";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { defaultDenyList, DenyListStore } from "./deny-list";
import { engineStatus } from "./engine-status";

const silent = { info: () => {}, warn: () => {}, error: () => {} };

let root: string;
let store: Store;
let manager: HostManager;
let denyLists: DenyListStore;

beforeAll(async () => {
  // Short root: socket paths must stay under 104 bytes.
  root = mkdtempSync(join(tmpdir(), "es-"));
  const agentDir = join(root, "agent");
  mkdirSync(agentDir);
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  denyLists = new DenyListStore({ store });
  manager = new HostManager({
    dataDir: join(root, "data"),
    logsDir: join(root, "logs"),
    log: silent,
    agentDir,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, PI_CODING_AGENT_DIR: agentDir },
    resolveRelease: () => ({
      source: "bundled",
      version: BUNDLED_PI_VERSION,
      reason: "untested",
      note: "pi 1.11.0 is installed; canopy is tested with 1.10.x.",
    }),
    bind: () => {},
  });
  await manager.start();
});

afterAll(async () => {
  await manager.shutdownAll({ graceful: false });
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("engineStatus", { timeout: 30_000 }, () => {
  it("reports the release, the cache fix, each host and the deny-lists", async () => {
    const before = await engineStatus({ hosts: manager, denyLists });
    expect(before).toEqual({
      pi: {
        source: "bundled",
        version: BUNDLED_PI_VERSION,
        reason: "untested",
        note: "pi 1.11.0 is installed; canopy is tested with 1.10.x.",
      },
      testedRange: TESTED_PI_RANGE,
      cacheFix: "patch",
      hosts: [],
      denyLists: { interactive: defaultDenyList("interactive"), tree: defaultDenyList("tree") },
      defaultDenyLists: {
        interactive: defaultDenyList("interactive"),
        tree: defaultDenyList("tree"),
      },
    });

    const host = await manager.acquire("interactive", "terminal:t1");
    const after = await engineStatus({ hosts: manager, denyLists });
    expect(after.cacheFix).toBe("patch");
    expect(after.hosts).toEqual([
      {
        hostId: host.hostId,
        class: "interactive",
        pid: host.hello.pid,
        piVersion: BUNDLED_PI_VERSION,
        state: "running",
        sessions: 1,
        rssBytes: expect.any(Number),
        startedAt: expect.any(Number),
      },
    ]);
    expect(after.hosts[0]?.rssBytes).toBeGreaterThan(10_000_000);
  });
});
