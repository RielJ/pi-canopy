/** The session file's lock between real processes: a dead owner's lock is free at once. */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { check, lock } from "proper-lockfile";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLockedError, isSessionLocked, lockSession } from "../session-lock";

const CHILD = fileURLToPath(new URL("../fixtures/lock-child.ts", import.meta.url));
const children: ChildProcess[] = [];
let root = "";
let file = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "canopy-lock-"));
  file = join(root, "s.jsonl");
});
afterEach(async () => {
  await Promise.all(children.splice(0).map(kill));
  rmSync(root, { recursive: true, force: true });
});

async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

/** Starts a process that takes the lock once `go` exists. */
function contender(go: string) {
  const child = spawn("bun", [CHILD, file, go], { stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
  const line = (index: number) =>
    vi.waitFor(
      () => {
        const text = out.split("\n").slice(0, -1)[index];
        if (text === undefined) throw new Error(`no line ${index} yet`);
        return text;
      },
      { timeout: 20_000, interval: 10 },
    );
  return { child, ready: () => line(0), result: () => line(1) };
}

async function holder(): Promise<ChildProcess> {
  const go = join(root, "go-holder");
  writeFileSync(go, "");
  const { child, result } = contender(go);
  expect(await result()).toBe("held");
  return child;
}

const refused = () => lockSession(file, () => {}).then(() => false, isLockedError);
const age = () => {
  const old = new Date(Date.now() - 60_000);
  utimesSync(`${file}.lock`, old, old);
};

describe("session lock", { timeout: 60_000 }, () => {
  it("is free at once when its owner was killed", async () => {
    await kill(await holder());
    expect(existsSync(`${file}.lock`)).toBe(true);
    const start = Date.now();
    expect(await isSessionLocked(file)).toBe(false);
    const release = await lockSession(file, () => {});
    expect(Date.now() - start).toBeLessThan(2_000);
    expect(await isSessionLocked(file)).toBe(true);
    await release();
    expect(await isSessionLocked(file)).toBe(false);
    expect(existsSync(`${file}.lock`) || existsSync(`${file}.lock.owner`)).toBe(false);
  });

  it("stays with a live owner, also one suspended past the stale time", async () => {
    const child = await holder();
    expect(await refused()).toBe(true);
    child.kill("SIGSTOP");
    // Real time: on macOS an mtime set before the folder's birth moves its birth time too.
    await vi.waitFor(
      async () => expect(await check(file, { realpath: false, stale: 10_000 })).toBe(false),
      { timeout: 20_000, interval: 250 },
    );
    expect(await isSessionLocked(file)).toBe(true);
    expect(await refused()).toBe(true);
  });

  it("goes to exactly one of the hosts that race for a dead owner's lock", async () => {
    for (let round = 0; round < 5; round++) {
      await kill(await holder());
      const go = join(root, `go-${round}`);
      const racers = Array.from({ length: 6 }, () => contender(go));
      await Promise.all(racers.map((racer) => racer.ready()));
      writeFileSync(go, "");
      const results = await Promise.all(racers.map((racer) => racer.result()));
      expect(results.toSorted()).toEqual(["held", ...Array<string>(5).fill("refused")]);
      await Promise.all(racers.map((racer) => kill(racer.child)));
    }
  });

  it("does not take a lock that a dead owner's leftover record was not written for", async () => {
    await kill(await holder());
    // An older host, which writes no record, took the lock over.
    rmSync(`${file}.lock`, { recursive: true });
    const release = await lock(file, { realpath: false });
    expect(existsSync(`${file}.lock.owner`)).toBe(true);
    expect(await refused()).toBe(true);
    await release();
  });

  it("takes a lock without a record only once it is stale", async () => {
    mkdirSync(`${file}.lock`);
    expect(await refused()).toBe(true);
    age();
    await (
      await lockSession(file, () => {})
    )();
  });
});
