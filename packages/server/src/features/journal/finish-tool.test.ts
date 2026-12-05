import type { WriteSummaryHandler } from "@/features/threads/write-summary";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { FinishResultSchema } from "@pi-canopy/shared/journal/finish";
import type { Plan, PlanBranch } from "@pi-canopy/shared/threads/plan";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import type { CheckJob, CheckResult } from "@/features/checks/check-queue";
import type { ReviewInput, ReviewVerdict } from "@/features/checks/manual-review";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, describe, expect, it } from "vitest";
import { createFixture, tempDir } from "@/features/build/testing/git-fixture";
import { PlanDocs } from "@/features/plans/plan-docs";
import {
  openToolHarness,
  resultText,
  type ToolHarness,
} from "@/features/runs/tools/testing/tool-harness";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { git } from "@/features/threads/repo";
import { commitLeftovers, createFinishTool } from "./finish-tool";
import { JournalEntries, journalKey } from "./journal-store";

const ctx = BACKGROUND_CONTEXT;

const ARGS = {
  summary: "Added the parser",
  contracts: [{ name: "parse", path: "src/a/x.ts", signature: "(s: string) => Ast" }],
  verify: "pnpm test parser",
};

let dir: string | undefined;
let h: ToolHarness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

function threadDoc(fields: Partial<ThreadDoc>): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "fork",
    title: "Parser",
    rootId: "1",
    parentId: "1",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "build",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...fields,
  });
}

async function setUp(
  fields: (input: { worktree: string; startSha: string }) => Partial<ThreadDoc>,
  options: { tool?: ToolRegistration; branch?: Partial<PlanBranch>; headLed?: boolean } = {},
) {
  dir = await tempDir("finish-tool-");
  const repo = await createFixture(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  const startSha = repo.commit("init");
  await repo.write("src/a/x.ts", "export const x = 1;\n");
  repo.commit("parser");
  await repo.write("README.md", "hello again\n");
  await repo.write("src/b.ts", "export const b = 1;\n");
  h = await openToolHarness({ dir, tools: [options.tool ?? createFinishTool()] });
  const threadId = String(h.conversation.id);
  const plan = {
    id: "p1",
    threadId: "1",
    toolCallId: "call-0",
    taskId: "task-0",
    state: "launched",
    branches: [
      {
        key: "b1",
        title: "Parser",
        brief: "Build it.",
        mode: "build",
        dependsOn: [],
        tags: [],
        owns: ["src/a"],
        ...options.branch,
      },
    ],
    launched: { requestId: "r1", threadIds: { b1: threadId } },
    createdAt: 1,
    updatedAt: 1,
  } satisfies Plan;
  // Tree-roles FR-P4: a HEAD-led tree's node sits under its own HEAD root.
  const under = options.headLed === true ? { rootId: "head", parentId: "head" } : {};
  const doc = threadDoc({ ...fields({ worktree: repo.path, startSha }), ...under });
  await h.harness.commit(async (tx) => {
    await tx.doc(ThreadDocs, threadId, doc);
    await tx.doc(PlanDocs, plan.id, { plan });
    if (options.headLed === true) {
      await tx.doc(
        ThreadDocs,
        "head",
        threadDoc({
          kind: "head",
          title: "Head",
          rootId: "head",
          parentId: null,
          mode: "discuss",
          lead: "head",
        }),
      );
    }
  }, ctx);
  return { h, threadId };
}

const build = ({ worktree, startSha }: { worktree: string; startSha: string }) => ({
  branch: "canopy/parser",
  worktree,
  startSha,
});

describe("finish", () => {
  it("stores the note in the journal and as the summary, and leaves the node active", async () => {
    const { h, threadId } = await setUp((repo) => ({ build: build(repo), planId: "p1" }));
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(false);
    const { note } = FinishResultSchema.parse(result.details);
    expect(note.filesChanged).toEqual(["README.md", "src/a/x.ts", "src/b.ts"]);
    expect(note.filesOutsideOwns).toEqual(["README.md", "src/b.ts"]);
    expect(note.contracts).toEqual([{ ...ARGS.contracts[0], version: 1 }]);
    expect(resultText(result)).toContain("outside the paths you own: README.md, src/b.ts");
    expect(resultText(result)).toContain("Your uncommitted changes were committed.");

    const entry = await h.harness.snapshot(
      JournalEntries,
      journalKey("1", `note/${threadId}/call-1`),
      ctx,
    );
    expect(entry).toMatchObject({ type: "note", rootId: "1", nodeId: threadId, note });
    const row = ThreadDocSchema.parse(await h.harness.snapshot(ThreadDocs, threadId, ctx));
    expect(row.lifecycle).toBe("active");
    expect(row.summary).toContain("Added the parser");
    expect(row.summary).toContain("Verify: pnpm test parser");
    const worktree = row.build?.worktree ?? "";
    expect(await git(worktree, ["status", "--porcelain"])).toEqual({ kind: "ok", stdout: "" });
    const subject = await git(worktree, ["log", "-1", "--format=%s"]);
    expect(subject).toEqual({ kind: "ok", stdout: "Uncommitted changes at finish" });
  });

  it("counts a path the parent granted after Launch as owned", async () => {
    const { h } = await setUp((repo) => ({
      build: build(repo),
      planId: "p1",
      ownsGranted: ["src/b.ts"],
    }));
    const { note } = FinishResultSchema.parse((await h.call("finish", ARGS)).details);
    expect(note.filesOutsideOwns).toEqual(["README.md"]);
  });

  it("counts nothing as outside for a thread no plan created", async () => {
    const { h } = await setUp((repo) => ({ build: build(repo) }));
    const { note } = FinishResultSchema.parse((await h.call("finish", ARGS)).details);
    expect(note.filesOutsideOwns).toEqual([]);
  });

  it("refuses in a discuss node", async () => {
    const { h, threadId } = await setUp(() => ({ mode: "discuss" }));
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toBe("finish works only in a Build node.");
    const row = ThreadDocSchema.parse(await h.harness.snapshot(ThreadDocs, threadId, ctx));
    expect(row.summary).toBeNull();
  });
});

describe("commitLeftovers", () => {
  it("refuses while a merge has unresolved files", async () => {
    const calls: string[][] = [];
    const result = await commitLeftovers({ worktree: "/w", summary: "s" }, async (_cwd, args) => {
      calls.push([...args]);
      return { kind: "ok", stdout: "UU src/a.ts\n M src/b.ts" };
    });
    expect(result.kind).toBe("failed");
    expect(calls).toEqual([["status", "--porcelain"]]);
  });

  it("does nothing in a clean worktree", async () => {
    const result = await commitLeftovers({ worktree: "/w", summary: "s" }, async () => ({
      kind: "ok",
      stdout: "",
    }));
    expect(result).toEqual({ kind: "clean" });
  });
});

describe("finish with the code gate (K4)", () => {
  function fakeChecks(exitCodes: number[]) {
    const jobs: CheckJob[] = [];
    return {
      jobs,
      run: async (job: CheckJob): Promise<CheckResult> => {
        jobs.push(job);
        const exitCode = exitCodes.shift() ?? 0;
        return {
          outcome: exitCode === 0 ? "pass" : exitCode === 127 ? "env" : "fail",
          command: job.argv.join(" "),
          exitCode,
          timedOut: false,
          head: exitCode === 0 ? "" : "FAIL src/a/x.test.ts",
          moreLines: 0,
          logPath: "/logs/1.log",
          waitedMs: 0,
          durationMs: 1,
        };
      },
    };
  }

  const launched = (repo: { worktree: string; startSha: string }) => ({
    build: { ...build(repo), requestId: "launch-1" },
    planId: "p1",
  });

  async function row(threadId: string) {
    return ThreadDocSchema.parse(await h?.harness.snapshot(ThreadDocs, threadId, ctx));
  }

  it("runs accept in the worktree and stores the note and a pass", async () => {
    const checks = fakeChecks([0]);
    const { h, threadId } = await setUp(launched, {
      tool: createFinishTool({ checks }),
      branch: { accept: ["pnpm test src/a"] },
    });
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(false);
    expect(resultText(result)).toContain("The gate passed.");
    const doc = await row(threadId);
    expect(checks.jobs.map((job) => [job.argv, job.cwd, job.priority])).toEqual([
      [["pnpm", "test", "src/a"], doc.build?.worktree, "gate"],
    ]);
    expect(doc.gate).toMatchObject({ result: "pass", requestId: "launch-1", toParent: false });
    expect(doc.gate?.filesOutsideOwns).toEqual(["README.md", "src/b.ts"]);
    expect(doc.summary).toContain("Added the parser");
    // K2: this launch called finish, so its stop gets no nudge.
    expect(doc.build?.finishedFor).toBe("launch-1");
  });

  it("returns a failure the node can fix, without storing the note", async () => {
    const checks = fakeChecks([1]);
    const { h, threadId } = await setUp(launched, {
      tool: createFinishTool({ checks }),
      branch: { accept: ["pnpm test src/a"] },
    });
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("`pnpm test src/a` exited 1");
    expect(resultText(result)).toContain("FAIL src/a/x.test.ts");
    expect(resultText(result)).toContain("2 retries left");
    const doc = await row(threadId);
    expect(doc.gate).toMatchObject({ result: "fail", failures: 1, toParent: false });
    expect(doc.summary).toBeNull();
    // K2: a fix the node did not make is a silent stop, so it is nudged.
    expect(doc.build?.finishedFor).toBeUndefined();
  });

  it("hands the third failure to the parent and stores the note", async () => {
    const checks = fakeChecks([1, 1, 1]);
    const { h, threadId } = await setUp(launched, {
      tool: createFinishTool({ checks }),
      branch: { accept: ["pnpm test src/a"] },
      headLed: true,
    });
    await h.call("finish", ARGS);
    await h.call("finish", ARGS);
    const third = await h.call("finish", ARGS);
    expect(resultText(third)).toContain("your parent decides");
    const doc = await row(threadId);
    expect(doc.gate).toMatchObject({ result: "fail", failures: 3, toParent: true });
    expect(doc.summary).toContain("Added the parser");
  });

  // Tree-roles FR-P4: outside a HEAD-led tree no parent judges with reopen_child.
  it("hands the third failure to the user in a tree with no judging parent", async () => {
    const checks = fakeChecks([1, 1, 1]);
    const { h } = await setUp(launched, {
      tool: createFinishTool({ checks }),
      branch: { accept: ["pnpm test src/a"] },
    });
    await h.call("finish", ARGS);
    await h.call("finish", ARGS);
    const text = resultText(await h.call("finish", ARGS));
    expect(text).toContain("so the user decides");
    expect(text).not.toContain("parent");
  });

  it("sends an environment failure to the parent at once", async () => {
    const { h, threadId } = await setUp(launched, {
      tool: createFinishTool({ checks: fakeChecks([127]) }),
      branch: { accept: ["missing-tool"] },
    });
    expect(resultText(await h.call("finish", ARGS))).toContain("environment problem");
    expect((await row(threadId)).gate).toMatchObject({ result: "env", toParent: true });
  });

  describe("setting Done (K1b)", () => {
    /** A `done` handler that records its calls. `finishDone`'s own tests cover the lifecycle. */
    function doneSpy() {
      const calls: { threadId: string; summary: string }[] = [];
      const handler: WriteSummaryHandler = async ({ threadId, summary }) => {
        calls.push({ threadId, summary });
        return { ok: true };
      };
      return { calls, done: () => handler };
    }

    it("sets Done after the gate passes, with no completion turn, and ends the run", async () => {
      const spy = doneSpy();
      const { h, threadId } = await setUp(launched, {
        tool: createFinishTool({ checks: fakeChecks([0]), done: spy.done }),
        branch: { accept: ["pnpm test src/a"] },
      });
      const result = await h.call("finish", ARGS, { terminates: true });
      expect(result.isError).toBe(false);
      expect(resultText(result)).toContain("This node is Done.");
      expect(spy.calls).toEqual([
        { threadId, summary: expect.stringContaining("Added the parser") },
      ]);
    });

    it("leaves the node active when the gate fails", async () => {
      const spy = doneSpy();
      const { h, threadId } = await setUp(launched, {
        tool: createFinishTool({ checks: fakeChecks([1]), done: spy.done }),
        branch: { accept: ["pnpm test src/a"] },
      });
      expect((await h.call("finish", ARGS)).isError).toBe(true);
      expect(spy.calls).toEqual([]);
      expect((await row(threadId)).lifecycle).toBe("active");
    });

    it("leaves Done to the completion turn when no gate ran", async () => {
      const spy = doneSpy();
      const { h, threadId } = await setUp(launched, {
        tool: createFinishTool({ done: spy.done }),
        branch: { accept: ["pnpm test src/a"] },
      });
      const result = await h.call("finish", ARGS);
      expect(resultText(result)).not.toContain("Done");
      expect(spy.calls).toEqual([]);
      expect((await row(threadId)).lifecycle).toBe("active");
    });

    it("does not set Done when the gate goes to the parent", async () => {
      const spy = doneSpy();
      const { h } = await setUp(launched, {
        tool: createFinishTool({ checks: fakeChecks([127]), done: spy.done }),
        branch: { accept: ["missing-tool"] },
      });
      await h.call("finish", ARGS);
      expect(spy.calls).toEqual([]);
    });
  });

  describe("with acceptManual bars (K8)", () => {
    function fakeReviewer(verdicts: (ReviewVerdict | Error)[]) {
      const inputs: ReviewInput[] = [];
      return {
        inputs,
        review: async (input: ReviewInput): Promise<ReviewVerdict> => {
          inputs.push(input);
          const next = verdicts.shift() ?? { verdict: "approve" };
          if (next instanceof Error) throw next;
          return next;
        },
      };
    }
    const bars = { accept: ["pnpm test src/a"], acceptManual: [{ bar: "Errors name the file" }] };

    it("reviews the bars after the commands pass, with the brief, note and diff", async () => {
      const reviewer = fakeReviewer([{ verdict: "approve" }]);
      const { h, threadId } = await setUp(launched, {
        tool: createFinishTool({ checks: fakeChecks([0]), review: () => reviewer.review }),
        branch: bars,
      });
      const result = await h.call("finish", ARGS);
      expect(resultText(result)).toContain("A reviewer approved your manual bars.");
      expect(reviewer.inputs).toHaveLength(1);
      expect(reviewer.inputs[0]?.bars).toEqual(["Errors name the file"]);
      expect(reviewer.inputs[0]?.note).toContain("Added the parser");
      expect(reviewer.inputs[0]?.diff).toContain("diff --git a/src/a/x.ts");
      expect((await row(threadId)).gate).toMatchObject({
        result: "pass",
        review: { verdict: "approve" },
      });
    });

    it("returns the reviewer's fix to the node as a gate failure", async () => {
      const reviewer = fakeReviewer([{ verdict: "fix", feedback: "Errors omit the file." }]);
      const { h, threadId } = await setUp(launched, {
        tool: createFinishTool({ checks: fakeChecks([0]), review: () => reviewer.review }),
        branch: bars,
      });
      const result = await h.call("finish", ARGS);
      expect(result.isError).toBe(true);
      expect(resultText(result)).toContain(
        "A reviewer checked your manual bars: Errors omit the file.",
      );
      expect(resultText(result)).toContain("2 retries left");
      const doc = await row(threadId);
      expect(doc.gate).toMatchObject({ result: "fail", failures: 1, review: { verdict: "fix" } });
      expect(doc.summary).toBeNull();
    });

    it("skips the review when the commands fail, and records an error when it throws", async () => {
      const reviewer = fakeReviewer([new Error("model down")]);
      const { h, threadId } = await setUp(launched, {
        tool: createFinishTool({ checks: fakeChecks([1, 0]), review: () => reviewer.review }),
        branch: bars,
      });
      await h.call("finish", ARGS);
      expect(reviewer.inputs).toEqual([]);
      const second = await h.call("finish", ARGS);
      expect(resultText(second)).toContain("The reviewer could not run");
      expect((await row(threadId)).gate).toMatchObject({
        result: "pass",
        review: { verdict: "error", feedback: "model down" },
      });
    });

    it("records an error without calling the reviewer when git cannot read the diff", async () => {
      const reviewer = fakeReviewer([{ verdict: "fix", feedback: "I cannot see the diff." }]);
      const { h, threadId } = await setUp(launched, {
        tool: createFinishTool({
          checks: fakeChecks([0]),
          review: () => reviewer.review,
          // Thread 5868: `git diff` overflowed the output buffer, and three fix rounds went
          // to a reviewer that could not see the change.
          // `--name-only` (the owns check) still works; only the review's reads fail.
          git: async (cwd, args) =>
            args.includes("--numstat") || args.includes("--no-color")
              ? { kind: "failed" }
              : git(cwd, args),
        }),
        branch: bars,
      });
      await h.call("finish", ARGS);
      expect(reviewer.inputs).toEqual([]);
      expect((await row(threadId)).gate).toMatchObject({
        result: "pass",
        review: { verdict: "error" },
      });
    });

    it("never sends a needsYou bar to the reviewer, and pings you about it", async () => {
      const reviewer = fakeReviewer([]);
      const { h, threadId } = await setUp(launched, {
        tool: createFinishTool({ checks: fakeChecks([0]), review: () => reviewer.review }),
        branch: {
          accept: ["pnpm test src/a"],
          acceptManual: [{ bar: "Looks right", needsYou: true }],
        },
      });
      await h.call("finish", ARGS);
      expect(reviewer.inputs).toEqual([]);
      expect((await row(threadId)).gate?.review).toEqual({
        verdict: "approve",
        feedback: "",
        needsYou: ["Looks right"],
      });
      const conversation = await h.harness.conversation(h.conversation.id, ctx);
      const page = await conversation?.entries({ order: "ascending" }, 100, undefined, ctx);
      const notices = (page?.items ?? []).filter((entry) => entry.kind === "canopy.notice");
      expect(notices.map((entry) => entry.data)).toEqual([
        {
          cause: "sign_off",
          text: "This node finished, and one bar needs your sign-off.",
          bars: ["Looks right"],
        },
      ]);
    });
  });

  it("records none for an old plan's node with no bar", async () => {
    const checks = fakeChecks([]);
    const { h, threadId } = await setUp(launched, { tool: createFinishTool({ checks }) });
    await h.call("finish", ARGS);
    expect((await row(threadId)).gate).toMatchObject({ result: "none", toParent: true });
    expect(checks.jobs).toEqual([]);
  });
});
