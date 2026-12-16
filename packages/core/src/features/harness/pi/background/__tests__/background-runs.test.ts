import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackgroundRuns, EXIT_GRACE_MS } from "../background-runs";
import type { MultiRun } from "../multi-runs-reader";
import { GONE_FAILURE } from "../stale-runs";

let root: string;
let dataDir: string;
let multiRuns: string;
let clock: number;
let warnings: object[];
let runs: BackgroundRuns;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bg-runs-"));
  dataDir = join(root, "data");
  multiRuns = join(dataDir, "multi-runs");
  clock = 1_000_000;
  warnings = [];
  runs = new BackgroundRuns({
    dataDir,
    log: { warn: (fields) => warnings.push(fields) },
    now: () => clock,
  });
});

afterEach(() => {
  runs.dispose();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function writeRun(id: string, patch: Partial<MultiRun> = {}): string {
  const dir = join(multiRuns, id);
  mkdirSync(dir, { recursive: true });
  const run: MultiRun = {
    id,
    kind: "plan",
    task: "plan the thing",
    createdAt: "2026-12-16T00:00:00.000Z",
    members: [
      {
        key: "A",
        label: "Plan A",
        model: "anthropic/claude-opus-5-5",
        sessionFile: join(dir, "A.session.jsonl"),
        outputFile: join(dir, "A.md"),
        status: "running",
      },
    ],
    ...patch,
  };
  writeFileSync(join(dir, "run.json"), JSON.stringify(run));
  writeFileSync(join(dir, "A.md"), "plan A output");
  return dir;
}

function settle(dir: string, id: string): void {
  writeRun(id, {
    deliveredAt: "2026-12-16T00:01:00.000Z",
    members: [
      {
        key: "A",
        label: "Plan A",
        model: "anthropic/claude-opus-5-5",
        sessionFile: join(dir, "A.session.jsonl"),
        status: "done",
      },
    ],
  });
}

describe("BackgroundRuns", () => {
  it("lists a run a session's pi child points into, read from its origin while it runs", async () => {
    const dir = writeRun("plan-1");
    await runs.children("pt_node", [{ pid: 10, sessionFile: join(dir, "A.session.jsonl") }]);

    const listed = await runs.list("pt_node");

    expect(listed.map((r) => [r.runId, r.archived, r.dir, r.run.members[0]?.status])).toEqual([
      ["plan-1", false, dir, "running"],
    ]);
    expect(runs.liveCount("pt_node")).toBe(1);
    expect(await runs.list("pt_other")).toEqual([]);
  });

  it("copies a settled run into the archive once the session is idle, so pruning keeps it", async () => {
    const dir = writeRun("plan-1");
    await runs.children("pt_node", [{ pid: 10, sessionFile: join(dir, "A.session.jsonl") }]);
    await runs.children("pt_node", []);
    settle(dir, "plan-1");

    await runs.status("pt_node", "running");
    expect((await runs.list("pt_node"))[0]?.archived).toBe(false);

    await runs.status("pt_node", "idle");
    rmSync(dir, { recursive: true });
    const [entry] = await runs.list("pt_node");

    expect(entry?.archived).toBe(true);
    expect(entry?.run.members[0]?.status).toBe("done");
    expect(readFileSync(join(entry?.dir ?? "", "A.md"), "utf8")).toBe("plan A output");
  });

  it("does not archive a run that was not delivered yet", async () => {
    const dir = writeRun("plan-1");
    await runs.children("pt_node", [{ pid: 10, sessionFile: join(dir, "A.session.jsonl") }]);
    await runs.status("pt_node", "idle");

    expect((await runs.list("pt_node"))[0]?.archived).toBe(false);
  });

  it("marks a running member whose process is gone failed, after the exit grace", async () => {
    const dir = writeRun("plan-1");
    await runs.children("pt_node", [{ pid: 10, sessionFile: join(dir, "A.session.jsonl") }]);
    await runs.children("pt_node", []);

    clock += EXIT_GRACE_MS - 1;
    expect((await runs.list("pt_node"))[0]?.run.members[0]?.status).toBe("running");

    clock += 2;
    const member = (await runs.list("pt_node"))[0]?.run.members[0];
    expect([member?.status, member?.failure]).toEqual(["error", GONE_FAILURE]);
  });

  it("marks a running member failed when no host ever reported its process", async () => {
    const dir = writeRun("plan-1");
    // A run noted before a server restart: the new server hears no children for it.
    await runs.children("pt_node", [{ pid: 10, sessionFile: join(dir, "A.session.jsonl") }]);
    const restarted = new BackgroundRuns({ dataDir, log: { warn: () => {} }, now: () => clock });

    expect((await restarted.list("pt_node"))[0]?.run.members[0]?.status).toBe("error");
  });

  it("skips a run whose manifest is half written", async () => {
    const dir = writeRun("plan-1");
    await runs.children("pt_node", [{ pid: 10, sessionFile: join(dir, "A.session.jsonl") }]);
    writeFileSync(join(dir, "run.json"), '{"id": "plan-1", "kin');

    expect(await runs.list("pt_node")).toEqual([]);
  });

  it("keeps a badge per live run, and drops it once the exit grace says no member runs", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const dir = writeRun("plan-1", {
      members: ["A", "B"].map((key) => ({
        key,
        label: `Plan ${key}`,
        model: "m",
        sessionFile: join(multiRuns, "plan-1", `${key}.session.jsonl`),
        status: "running" as const,
      })),
    });
    const changed: string[] = [];
    runs.onBadgesChange((key) => changed.push(key));
    const child = (key: string, pid: number) => ({
      pid,
      sessionFile: join(dir, `${key}.session.jsonl`),
    });

    await runs.children("pt_node", [child("A", 10), child("B", 11)]);
    expect(runs.badges("pt_node")).toEqual([
      { runId: "plan-1", kind: "plan", finished: 0, total: 2 },
    ]);

    // Both exit before superpowers writes their status: still running within the grace.
    await runs.children("pt_node", []);
    expect(runs.badges("pt_node")?.[0]?.finished).toBe(0);

    clock += EXIT_GRACE_MS + 100;
    vi.advanceTimersByTime(EXIT_GRACE_MS + 100);
    await runs.list("pt_node");
    expect(runs.badges("pt_node")).toBeUndefined();
    expect(changed).toEqual(["pt_node", "pt_node"]);
  });

  it("logs, and keeps going, when a session key is not a safe path segment", async () => {
    await runs.children("../escape", [{ pid: 10, sessionFile: join(multiRuns, "x", "A.jsonl") }]);

    expect(warnings).toHaveLength(1);
  });
});
