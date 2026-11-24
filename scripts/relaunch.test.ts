/** `scripts/relaunch.sh`, the `just start` loop: relaunch on exit 75, stop on anything else. */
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

/**
 * Runs relaunch.sh on a bash child that logs each start and PI_CANOPY_SUPERVISED, then exits with
 * the next code from `codes`.
 */
function relaunch(codes: number[]): { status: number | null; runs: string[] } {
  const dir = mkdtempSync(path.join(tmpdir(), "relaunch-"));
  tempRoots.push(dir);
  const log = path.join(dir, "log");
  const child = [
    `n=$(cat "${dir}/n" 2>/dev/null || echo 0)`,
    `echo "run $n supervised=$PI_CANOPY_SUPERVISED" >> "${log}"`,
    `echo $((n + 1)) > "${dir}/n"`,
    `codes=(${codes.join(" ")})`,
    `exit "\${codes[$n]}"`,
  ].join("\n");
  const result = spawnSync(RELAUNCH, ["bash", "-c", child], { encoding: "utf8" });
  return { status: result.status, runs: readFileSync(log, "utf8").trim().split("\n") };
}

describe("relaunch.sh", () => {
  it("runs the command again after each exit 75 and stops with the first other code", () => {
    const { status, runs } = relaunch([75, 75, 3]);
    expect(status).toBe(3);
    expect(runs).toEqual(["run 0 supervised=1", "run 1 supervised=1", "run 2 supervised=1"]);
  });

  it("stops on a clean exit", () => {
    const { status, runs } = relaunch([0]);
    expect(status).toBe(0);
    expect(runs).toEqual(["run 0 supervised=1"]);
  });
});
