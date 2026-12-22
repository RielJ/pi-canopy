/**
 * `scripts/relaunch.sh`, the `just canopy` and `just start` loop: relaunch on exit 75, retry a
 * failed run with backoff, stop on a clean exit or when the loop itself is told to stop.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const RELAUNCH = path.join(import.meta.dirname, "relaunch.sh");
const tempRoots: string[] = [];

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Relaunched = { status: number | null; runs: string[]; stderr: string };

/**
 * Runs relaunch.sh on a bash child that logs each start and PI_CANOPY_SUPERVISED, then exits with
 * the next code from `codes`. A code of "INT" makes the child send SIGINT to the loop and exit 1,
 * the way Ctrl-C reaches both. Retries wait 0 s.
 */
function relaunch(codes: (number | "INT")[], env: Record<string, string> = {}): Relaunched {
  const dir = mkdtempSync(path.join(tmpdir(), "relaunch-"));
  tempRoots.push(dir);
  const log = path.join(dir, "log");
  const child = [
    `n=$(cat "${dir}/n" 2>/dev/null || echo 0)`,
    `echo "run $n supervised=$PI_CANOPY_SUPERVISED" >> "${log}"`,
    `echo $((n + 1)) > "${dir}/n"`,
    `codes=(${codes.join(" ")})`,
    `code="\${codes[$n]}"`,
    `if [ "$code" = INT ]; then kill -INT "$PPID"; exit 1; fi`,
    `exit "$code"`,
  ].join("\n");
  const result = spawnSync(RELAUNCH, ["bash", "-c", child], {
    encoding: "utf8",
    env: { ...process.env, PI_CANOPY_RETRY_DELAY: "0", ...env },
  });
  return {
    status: result.status,
    runs: readFileSync(log, "utf8").trim().split("\n"),
    stderr: result.stderr,
  };
}

const runs = (count: number) => Array.from({ length: count }, (_, n) => `run ${n} supervised=1`);

describe("relaunch.sh", () => {
  it("runs the command again after each exit 75", () => {
    const result = relaunch([75, 75, 0]);
    expect(result.status).toBe(0);
    expect(result.runs).toEqual(runs(3));
  });

  it("stops on a clean exit", () => {
    const result = relaunch([0]);
    expect(result.status).toBe(0);
    expect(result.runs).toEqual(runs(1));
  });

  it("does not retry exit 2: the server refused its configuration", () => {
    const result = relaunch([2, 0]);
    expect(result.status).toBe(2);
    expect(result.runs).toEqual(runs(1));
    expect(result.stderr).toContain("configuration refused (exit 2), not starting again");
  });

  it("retries a failed run and keeps going once a run succeeds", () => {
    const result = relaunch([1, 3, 75, 0]);
    expect(result.status).toBe(0);
    expect(result.runs).toEqual(runs(4));
    expect(result.stderr).toContain("exited with 1, starting again in 0s (retry 1 of 5)");
    expect(result.stderr).toContain("exited with 3, starting again in 0s (retry 2 of 5)");
  });

  it("gives up after the retry limit of quick failures, with the last code", () => {
    const result = relaunch([1, 1, 1, 3], { PI_CANOPY_RETRY_MAX: "3" });
    expect(result.status).toBe(3);
    expect(result.runs).toEqual(runs(4));
    expect(result.stderr).toContain("failed 4 times in a row, giving up");
  });

  it("does not count a failure after a long run toward the limit", () => {
    // Every run counts as long when the reset threshold is 0 s.
    const result = relaunch([1, 1, 1, 0], {
      PI_CANOPY_RETRY_MAX: "1",
      PI_CANOPY_RETRY_RESET_AFTER: "0",
    });
    expect(result.status).toBe(0);
    expect(result.runs).toEqual(runs(4));
  });

  it("stops without retrying when the loop gets Ctrl-C", () => {
    const result = relaunch(["INT", 0]);
    expect(result.status).toBe(1);
    expect(result.runs).toEqual(runs(1));
  });

  it("stops on an exit by SIGINT or SIGTERM (130, 143)", () => {
    expect(relaunch([130, 0]).runs).toEqual(runs(1));
    expect(relaunch([143, 0]).status).toBe(143);
  });
});
