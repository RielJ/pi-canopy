import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it } from "vitest";
import type { ScratchTarget, ScratchWorktrees } from "@/features/runs/tools/scratch";
import { type CommitSha, isCommitSha } from "@/lib/git/commit-sha";
import type { CheckJob, CheckResult } from "./check-queue";
import { TREE_CHECK_SEGMENT, createTreeCheck } from "./tree-check";

function sha(digit: string): CommitSha {
  const value = digit.repeat(40);
  if (!isCommitSha(value)) throw new Error(`not a sha: ${value}`);
  return value;
}
const SHA_A = sha("a");
const SHA_B = sha("b");
const TARGET = { repoPath: "/repo", rootId: "root-1" };

function result(command: string, outcome: CheckResult["outcome"]): CheckResult {
  return {
    outcome,
    command,
    exitCode: outcome === "pass" ? 0 : 1,
    timedOut: false,
    head: outcome === "pass" ? "" : `${command} broke`,
    moreLines: 0,
    logPath: "",
    waitedMs: 0,
    durationMs: 1,
  };
}

/** A fake worktree service that records where the worktree is, and a queue that records jobs. */
function setUp(options: { failing?: string; ensureFails?: boolean } = {}) {
  const events: string[] = [];
  const worktrees: Pick<ScratchWorktrees, "ensure" | "remove"> = {
    ensure: async (target: ScratchTarget) => {
      if (options.ensureFails === true) return { ok: false, reason: "no space" };
      events.push(`ensure ${target.threadId} ${target.commit.slice(0, 1)}`);
      return { ok: true, path: `/wt/${target.rootId}/${target.threadId}`, created: false };
    },
    remove: async (target) => {
      events.push(`remove ${target.threadId}`);
      return { ok: true, path: "", created: false };
    },
  };
  const jobs: CheckJob[] = [];
  const queue = {
    run: async (job: CheckJob) => {
      jobs.push(job);
      const command = job.argv.join(" ");
      events.push(`run ${command}`);
      // Yield so a second run could interleave if the lock did not hold.
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push(`end ${command}`);
      return result(command, command === options.failing ? "fail" : "pass");
    },
  };
  return { check: createTreeCheck({ worktrees, queue }), events, jobs };
}

describe("tree check worktree (U5)", () => {
  it("moves the tree's check worktree to the commit and runs at rerun priority", async () => {
    const t = setUp();
    const run = await t.check.run({
      ...TARGET,
      commit: SHA_A,
      accept: ["pnpm test", "pnpm lint"],
      context: BACKGROUND_CONTEXT,
    });
    expect(run).toEqual({ result: "pass", failed: [], passed: ["pnpm test", "pnpm lint"] });
    expect(t.events[0]).toBe(`ensure ${TREE_CHECK_SEGMENT} a`);
    expect(t.jobs.map((job) => [job.cwd, job.priority])).toEqual([
      [`/wt/root-1/${TREE_CHECK_SEGMENT}`, "rerun"],
      [`/wt/root-1/${TREE_CHECK_SEGMENT}`, "rerun"],
    ]);
  });

  it("stops at the first failing command", async () => {
    const t = setUp({ failing: "pnpm test" });
    const run = await t.check.run({
      ...TARGET,
      commit: SHA_A,
      accept: ["pnpm test", "pnpm lint"],
      context: BACKGROUND_CONTEXT,
    });
    expect(run.result).toBe("fail");
    expect(run.failed.map((failure) => failure.command)).toEqual(["pnpm test"]);
    expect(t.jobs).toHaveLength(1);
  });

  it("never moves the worktree while another run of the same tree is going", async () => {
    const t = setUp();
    await Promise.all([
      t.check.run({ ...TARGET, commit: SHA_A, accept: ["one"], context: BACKGROUND_CONTEXT }),
      t.check.run({ ...TARGET, commit: SHA_B, accept: ["two"], context: BACKGROUND_CONTEXT }),
    ]);
    expect(t.events).toEqual([
      `ensure ${TREE_CHECK_SEGMENT} a`,
      "run one",
      "end one",
      `ensure ${TREE_CHECK_SEGMENT} b`,
      "run two",
      "end two",
    ]);
  });

  it("reports a worktree that could not be prepared as env, for a parent to decide", async () => {
    const t = setUp({ ensureFails: true });
    const run = await t.check.run({
      ...TARGET,
      commit: SHA_A,
      accept: ["pnpm test"],
      context: BACKGROUND_CONTEXT,
    });
    expect(run.result).toBe("env");
    expect(run.failed[0]?.head).toContain("no space");
    expect(t.jobs).toEqual([]);
  });

  it("runs nothing for no commands, and removes the worktree", async () => {
    const t = setUp();
    const run = await t.check.run({
      ...TARGET,
      commit: SHA_A,
      accept: [],
      context: BACKGROUND_CONTEXT,
    });
    expect(run.result).toBe("none");
    await t.check.remove(TARGET, BACKGROUND_CONTEXT);
    expect(t.events).toEqual([`remove ${TREE_CHECK_SEGMENT}`]);
  });
});
