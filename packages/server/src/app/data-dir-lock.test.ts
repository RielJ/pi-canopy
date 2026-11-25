import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireDataDirLock, DataDirLockedError, readServerInfo } from "./data-dir-lock";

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
});
