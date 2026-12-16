import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSessionFile } from "@/features/protocol/read-session";
import { ChildTracker } from "@/features/sessions/child-tracker";
import { SessionScope } from "@/features/sessions/session-scope";
import { memberPlan, startScriptedRun } from "../scripted-background-run";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "scripted-run-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function readRunJson(dir: string): {
  deliveredAt?: string;
  members: { key: string; status: string }[];
} {
  return JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
}

describe("scripted plan_multi run", () => {
  it("starts pi children the host counts, and marks each member done as it exits", async () => {
    const scope = new SessionScope();
    const counts: number[] = [];
    const tracker = new ChildTracker(scope, (key) => counts.push(tracker.count(key)));
    const { dir } = scope.run("session-1", () =>
      startScriptedRun({ task: "Plan it", root, runMs: 300 }),
    );

    expect(readRunJson(dir).members.map((m) => m.status)).toEqual(["running", "running"]);
    await expect.poll(() => readRunJson(dir).deliveredAt, { timeout: 5_000 }).toBeDefined();

    expect(readRunJson(dir).members.map((m) => m.status)).toEqual(["done", "done"]);
    expect(Math.max(...counts)).toBe(2);
    const session = await readSessionFile(join(dir, "A.session.jsonl"));
    expect(JSON.stringify(session.entries)).toContain("Plan A");
    expect(readFileSync(join(dir, "A.output.md"), "utf8")).toBe(memberPlan("A"));
    tracker.dispose();
  });
});
