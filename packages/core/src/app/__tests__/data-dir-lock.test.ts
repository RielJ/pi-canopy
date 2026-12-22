import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireDataDirLock,
  DataDirLockedError,
  processStartedAt,
  readServerInfo,
} from "../data-dir-lock";

/** A pid that belonged to a process that has exited. */
function deadPid(): number {
  const { pid } = spawnSync("true");
  if (pid === undefined) throw new Error("spawn failed");
  return pid;
}

describe("acquireDataDirLock", () => {
  let dataDir: string;
  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "canopy-lock-"));
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it("writes server.json and removes it on release", async () => {
    const lock = await acquireDataDirLock({ dataDir, port: 7999, release: "abc1234" });
    expect(await readServerInfo(dataDir)).toEqual({
      pid: process.pid,
      port: 7999,
      release: "abc1234",
      startedAt: expect.closeTo((await processStartedAt(process.pid)) ?? 0, -4),
    });
    await lock.release();
    expect(await readServerInfo(dataDir)).toBeUndefined();
    // Released: the next server takes it at once.
    const again = await acquireDataDirLock({ dataDir, port: 7999, release: null });
    await again.release();
  });

  it("refuses a second server while the first is alive", async () => {
    const lock = await acquireDataDirLock({ dataDir, port: 7999, release: null });
    try {
      const second = acquireDataDirLock({ dataDir, port: 8000, release: null, pid: deadPid() });
      await expect(second).rejects.toThrow(DataDirLockedError);
      await expect(second).rejects.toThrow(
        `another pi-canopy server (pid ${process.pid}, port 7999) is using ${dataDir}`,
      );
    } finally {
      await lock.release();
    }
  });

  it("reclaims a stale lock left by a crashed server", async () => {
    // What a SIGKILLed server leaves: the lock directory, no longer refreshed, and its server.json.
    const crashed = deadPid();
    await mkdir(join(dataDir, "server.lock"));
    const old = new Date(Date.now() - 60_000);
    await utimes(join(dataDir, "server.lock"), old, old);
    await writeFile(
      join(dataDir, "server.json"),
      JSON.stringify({ pid: crashed, port: 7999, release: null }),
    );

    const lock = await acquireDataDirLock({ dataDir, port: 8001, release: "new", staleMs: 2_000 });
    expect(await readServerInfo(dataDir)).toMatchObject({ pid: process.pid, port: 8001 });
    await lock.release();
  });

  it("takes its own pid's fresh lock at once: `bun --watch` reloads in the same process", async () => {
    await mkdir(join(dataDir, "server.lock"));
    await writeFile(
      join(dataDir, "server.json"),
      JSON.stringify({ pid: process.pid, port: 7999, release: null }),
    );
    const started = Date.now();
    const lock = await acquireDataDirLock({ dataDir, port: 8000, release: null });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect((await readServerInfo(dataDir))?.port).toBe(8000);
    await lock.release();
  });

  it("waits for a dead owner's fresh lock to go stale, then takes it", async () => {
    const crashed = deadPid();
    await mkdir(join(dataDir, "server.lock"));
    await writeFile(
      join(dataDir, "server.json"),
      JSON.stringify({ pid: crashed, port: 7999, release: null }),
    );
    const started = Date.now();
    const lock = await acquireDataDirLock({ dataDir, port: 8002, release: null, staleMs: 2_000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1_500);
    await lock.release();
  });

  /** What a server whose event loop stopped leaves: a lock nobody refreshed, and its server.json. */
  async function stalledOwner(startedAt: number | undefined): Promise<void> {
    await mkdir(join(dataDir, "server.lock"));
    const old = new Date(Date.now() - 60_000);
    await utimes(join(dataDir, "server.lock"), old, old);
    await writeFile(
      join(dataDir, "server.json"),
      JSON.stringify({ pid: process.pid, port: 7999, release: null, startedAt }),
    );
  }

  it("refuses a stale lock whose owner is alive: a stalled server still has the data dir", async () => {
    await stalledOwner(await processStartedAt(process.pid));
    const second = acquireDataDirLock({
      dataDir,
      port: 8003,
      release: null,
      staleMs: 2_000,
      pid: deadPid(),
    });
    await expect(second).rejects.toThrow(
      `another pi-canopy server (pid ${process.pid}, port 7999) is using ${dataDir}`,
    );
    expect(await readServerInfo(dataDir)).toMatchObject({ pid: process.pid, port: 7999 });
  });

  it("reclaims a stale lock when the named pid now belongs to another process", async () => {
    // After a reboot the crashed server's pid can be anything: its start time does not match.
    const started = await processStartedAt(process.pid);
    if (started === undefined) throw new Error("ps did not report a start time");
    await stalledOwner(started - 3_600_000);
    const mine = deadPid();
    const lock = await acquireDataDirLock({
      dataDir,
      port: 8004,
      release: null,
      staleMs: 2_000,
      pid: mine,
    });
    expect(await readServerInfo(dataDir)).toMatchObject({ pid: mine, port: 8004 });
    await lock.release();
  });

  it("takes a lost lock again and writes server.json again", { timeout: 15_000 }, async () => {
    const events: boolean[] = [];
    const lock = await acquireDataDirLock({
      dataDir,
      port: 8005,
      release: "abc",
      staleMs: 2_000,
      onCompromised: ({ reacquired }) => events.push(reacquired),
    });
    // What a second server leaves when it took the stale lock, found the port taken, and left.
    await rm(join(dataDir, "server.lock"), { recursive: true });
    await rm(join(dataDir, "server.json"));
    await vi.waitFor(() => expect(events).toEqual([true]), { timeout: 8_000, interval: 100 });
    expect(await readServerInfo(dataDir)).toMatchObject({ pid: process.pid, port: 8005 });
    expect((await stat(join(dataDir, "server.lock"))).isDirectory()).toBe(true);
    await lock.release();
  });

  it("reports a lost lock that another server holds", { timeout: 20_000 }, async () => {
    const events: { reacquired: boolean; heldByOther: boolean }[] = [];
    const lock = await acquireDataDirLock({
      dataDir,
      port: 8006,
      release: null,
      staleMs: 2_000,
      onCompromised: ({ reacquired, heldByOther }) => events.push({ reacquired, heldByOther }),
    });
    // Another server took the lock and keeps refreshing it.
    const held = join(dataDir, "server.lock");
    await rm(held, { recursive: true });
    await mkdir(held);
    const refresh = setInterval(() => {
      const at = new Date();
      void utimes(held, at, at).catch(() => {});
    }, 300);
    try {
      await vi.waitFor(() => expect(events).toEqual([{ reacquired: false, heldByOther: true }]), {
        timeout: 15_000,
        interval: 100,
      });
    } finally {
      clearInterval(refresh);
      await lock.release();
    }
  });
});
