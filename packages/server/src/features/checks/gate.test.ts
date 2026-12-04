import type { GateRecord } from "@pi-canopy/shared/gate/gate";
import { describe, expect, it } from "vitest";
import type { CheckJob, CheckResult } from "./check-queue";
import { type GateProgress, gateFailureText, gateRecord, runGate } from "./gate";

function result(command: string, outcome: CheckResult["outcome"], exitCode: number | null) {
  return {
    outcome,
    command,
    exitCode,
    timedOut: false,
    head: outcome === "pass" ? "" : `${command} broke\nline 2`,
    moreLines: 0,
    logPath: `/logs/${command.replaceAll(" ", "-")}.log`,
    waitedMs: 0,
    durationMs: 1,
  } satisfies CheckResult;
}

function queue(
  outcomes: Record<string, [CheckResult["outcome"], number | null]>,
  reused: ReadonlySet<string> = new Set(),
) {
  const jobs: CheckJob[] = [];
  let executed = 0;
  return {
    jobs,
    get executed() {
      return executed;
    },
    run: async (job: CheckJob) => {
      jobs.push(job);
      job.onStart?.({ waitedMs: 0 });
      const command = job.argv.join(" ");
      const [outcome, code] = outcomes[command] ?? ["pass", 0];
      if (!reused.has(command)) executed += 1;
      return {
        ...result(command, outcome, code),
        ...(reused.has(command)
          ? {
              reused: {
                at: 1,
                callerRef: "node:16846",
                logPath: "/logs/original.log",
                durationMs: 2_000,
              },
            }
          : {}),
      };
    },
  };
}

const base = { worktree: "/wt", manual: 0, now: () => 7 };

describe("runGate", () => {
  it("passes when every command passes, running them in order as gate jobs", async () => {
    const q = queue({});
    const progress: (GateProgress | null)[] = [];
    const run = await runGate({
      ...base,
      accept: ["pnpm test a", "pnpm lint"],
      queue: q,
      progress: (state) => progress.push(state),
    });
    expect(run).toEqual({ result: "pass", failed: [], passed: ["pnpm test a", "pnpm lint"] });
    expect(q.jobs.map((job) => [job.argv, job.cwd, job.priority])).toEqual([
      [["pnpm", "test", "a"], "/wt", "gate"],
      [["pnpm", "lint"], "/wt", "gate"],
    ]);
    expect(progress).toEqual([
      { state: "queued", since: 7 },
      { state: "checking" },
      { state: "queued", since: 7 },
      { state: "checking" },
      null,
    ]);
  });

  it("records every command served from the shared pass ledger", async () => {
    const q = queue({}, new Set(["pnpm test a", "pnpm lint"]));
    const run = await runGate({
      ...base,
      accept: ["pnpm test a", "pnpm lint"],
      queue: q,
    });
    expect(run.result).toBe("pass");
    expect(run.reused).toEqual([
      {
        command: "pnpm test a",
        at: 1,
        callerRef: "node:16846",
        logPath: "/logs/original.log",
        durationMs: 2_000,
      },
      {
        command: "pnpm lint",
        at: 1,
        callerRef: "node:16846",
        logPath: "/logs/original.log",
        durationMs: 2_000,
      },
    ]);
    expect(q.jobs).toHaveLength(2);
    expect(q.executed).toBe(0);
  });

  it("reruns only the command without a reusable pass", async () => {
    const q = queue({}, new Set(["pnpm lint"]));
    const run = await runGate({
      ...base,
      accept: ["pnpm test a", "pnpm lint"],
      queue: q,
    });
    expect(run.result).toBe("pass");
    expect(q.executed).toBe(1);
    expect(run.reused?.map((entry) => entry.command)).toEqual(["pnpm lint"]);
  });

  it("passes force through to the shared runtime", async () => {
    const q = queue({});
    await runGate({ ...base, accept: ["pnpm test"], queue: q, force: true });
    expect(q.jobs[0]?.force).toBe(true);
  });

  it("stops at the first failure", async () => {
    const q = queue({ "pnpm test a": ["fail", 1] });
    const run = await runGate({ ...base, accept: ["pnpm test a", "pnpm lint"], queue: q });
    expect(run.result).toBe("fail");
    expect(run.failed).toEqual([
      {
        command: "pnpm test a",
        outcome: "fail",
        exitCode: 1,
        head: "pnpm test a broke\nline 2",
        logPath: "/logs/pnpm-test-a.log",
      },
    ]);
    expect(q.jobs).toHaveLength(1);
  });

  it("reports env for a missing program and for an entry that is not one command", async () => {
    expect(
      (await runGate({ ...base, accept: ["nope"], queue: queue({ nope: ["env", 127] }) })).result,
    ).toBe("env");
    const chained = await runGate({ ...base, accept: ["a && b"], queue: queue({}) });
    expect(chained.result).toBe("env");
    expect(chained.failed[0]?.head).toContain("not one command");
  });

  it("is none with no bar, and pass with only manual bars", async () => {
    expect((await runGate({ ...base, accept: [], queue: queue({}) })).result).toBe("none");
    expect((await runGate({ ...base, manual: 1, accept: [], queue: queue({}) })).result).toBe(
      "pass",
    );
  });
});

describe("gateRecord", () => {
  const fail = { result: "fail" as const, failed: [], passed: [] };
  const record = (prior: GateRecord | undefined, reopens = 0, requestId = "r1") =>
    gateRecord({
      run: fail,
      requestId,
      prior,
      reopens,
      filesOutsideOwns: ["x.ts"],
      manual: 0,
      at: 1,
    });

  it("stores reuse attribution on the gate record", () => {
    const gate = gateRecord({
      run: {
        result: "pass",
        failed: [],
        passed: ["pnpm test"],
        reused: [
          {
            command: "pnpm test",
            at: 1,
            callerRef: "node:16846",
            logPath: "/logs/original.log",
            durationMs: 20,
          },
        ],
      },
      requestId: "r",
      prior: undefined,
      reopens: 0,
      filesOutsideOwns: [],
      manual: 0,
      at: 2,
    });
    expect(gate.reused?.[0]).toMatchObject({ command: "pnpm test", callerRef: "node:16846" });
  });

  it("lets the node retry twice, then hands the third failure to the parent", () => {
    const first = record(undefined);
    const second = record(first);
    const third = record(second);
    expect([first, second, third].map((gate) => [gate.failures, gate.toParent])).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
    expect(third.filesOutsideOwns).toEqual(["x.ts"]);
  });

  it("shares the budget with the parent's reopens", () => {
    expect(record(undefined, 2).toParent).toBe(true);
    expect(record(undefined, 1).toParent).toBe(false);
  });

  it("counts failures per launch", () => {
    const old = record(record(undefined));
    expect(record(old, 0, "r2").failures).toBe(1);
  });

  it("sends env and none to the parent at once, and a pass never", () => {
    for (const result of ["env", "none"] as const) {
      expect(
        gateRecord({
          run: { ...fail, result },
          requestId: "r",
          prior: undefined,
          reopens: 0,
          filesOutsideOwns: [],
          manual: 0,
          at: 1,
        }).toParent,
      ).toBe(true);
    }
    const pass = gateRecord({
      run: { ...fail, result: "pass" },
      requestId: "r",
      prior: undefined,
      reopens: 2,
      filesOutsideOwns: [],
      manual: 0,
      at: 1,
    });
    expect(pass.toParent).toBe(false);
  });
});

describe("gateFailureText", () => {
  it("names the command, the first lines, the log and the retries left", () => {
    const gate = gateRecord({
      run: {
        result: "fail",
        passed: [],
        failed: [
          { command: "pnpm test", outcome: "fail", exitCode: 1, head: "boom", logPath: "/l.log" },
        ],
      },
      requestId: "r",
      prior: undefined,
      reopens: 0,
      filesOutsideOwns: [],
      manual: 0,
      at: 1,
    });
    const text = gateFailureText(gate, 0, "parent");
    expect(text).toContain("`pnpm test` exited 1");
    expect(text).toContain("boom");
    expect(text).toContain("/l.log");
    expect(text).toContain("2 retries left");
    expect(gateFailureText({ ...gate, failures: 2 }, 0, "parent")).toContain("1 retry left");
  });

  it("names the user as the judge of a node with no judging parent (tree-roles FR-P4)", () => {
    const none = gateRecord({
      run: { result: "none", passed: [], failed: [] },
      requestId: "r",
      prior: undefined,
      reopens: 0,
      filesOutsideOwns: [],
      manual: 0,
      at: 1,
    });
    expect(gateFailureText(none, 0, "parent")).toContain("Your parent judges the work.");
    const text = gateFailureText(none, 0, "user");
    expect(text).toContain("The user judges the work.");
    expect(text).not.toContain("parent");
  });
});
