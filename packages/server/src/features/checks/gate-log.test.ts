import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GateFailure, GateRecord } from "@pi-canopy/shared/gate/gate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readGateLog } from "./gate-log";

let root: string;
let logDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gate-log-"));
  logDir = join(root, "check-logs");
  await mkdir(logDir);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function gate(failed: GateFailure[]): GateRecord {
  return {
    result: "fail",
    requestId: "r1",
    failures: 1,
    toParent: false,
    failed,
    filesOutsideOwns: [],
    manual: 0,
    at: 1,
  };
}

function failure(command: string, logPath: string): GateFailure {
  return { command, outcome: "fail", exitCode: 1, head: `${command} head`, logPath };
}

describe("readGateLog", () => {
  it("returns the tail of each failed command's log", async () => {
    const path = join(logDir, "test.log");
    await writeFile(path, "a\nb\nc\nd\n");
    const result = await readGateLog({ gate: gate([failure("test", path)]), logDir, tailLines: 2 });
    expect(result).toEqual({ entries: [{ command: "test", exitCode: 1, log: "c\nd" }] });
  });

  it("falls back to the head for a missing log, an empty path, or a path outside the folder", async () => {
    const outside = join(root, "secret.txt");
    await writeFile(outside, "do not read");
    const result = await readGateLog({
      gate: gate([
        failure("gone", join(logDir, "gone.log")),
        failure("never", ""),
        failure("escape", join(logDir, "..", "secret.txt")),
      ]),
      logDir,
    });
    expect(result.entries.map(({ log }) => log)).toEqual([
      "gone head",
      "never head",
      "escape head",
    ]);
  });

  it("is empty with no gate", async () => {
    expect(await readGateLog({ gate: undefined, logDir })).toEqual({ entries: [] });
  });
});
