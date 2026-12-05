import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "@/features/build/testing/git-fixture";
import {
  openToolHarness,
  resultText,
  type ToolHarness,
} from "@/features/runs/tools/testing/tool-harness";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { type CheckJob, type CheckQueue, createCheckQueue } from "./check-queue";
import { createRunCheckTool } from "./run-check-tool";

const ctx = BACKGROUND_CONTEXT;

let dir: string | undefined;
let h: ToolHarness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

function threadDoc(worktree: string | undefined): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "fork",
    title: "Parser",
    rootId: "1",
    parentId: "1",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: worktree === undefined ? "discuss" : "build",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...(worktree === undefined ? {} : { build: { branch: "b", worktree, startSha: "abc" } }),
  });
}

async function setUp(build = true, providedQueue?: CheckQueue) {
  dir = await tempDir("run-check-");
  const worktree = join(dir, "wt");
  await mkdir(worktree);
  const queue = providedQueue ?? createCheckQueue({ logDir: join(dir, "logs") });
  h = await openToolHarness({ dir, tools: [createRunCheckTool(queue)] });
  const threadId = String(h.conversation.id);
  await h.harness.commit(async (tx) => {
    await tx.doc(ThreadDocs, threadId, threadDoc(build ? worktree : undefined));
  }, ctx);
  return { h, worktree };
}

describe("run_check", () => {
  it("runs the command in the node's worktree and reports a pass", async () => {
    const { h, worktree } = await setUp();
    const result = await h.call("run_check", {
      command: "node -e 'console.log(process.cwd())'",
    });
    expect(result.isError).toBe(false);
    const text = resultText(result);
    expect(text).toMatch(/^pass: node -e/);
    expect(text).toContain(worktree);
    expect(result.details).toMatchObject({ outcome: "pass", exitCode: 0 });
  });

  it("shows reused attribution and passes force to pi-check", async () => {
    const jobs: CheckJob[] = [];
    const queue: CheckQueue = {
      pending: 0,
      running: 0,
      isHeavy: async () => true,
      run: async (job) => {
        jobs.push(job);
        return {
          outcome: "pass",
          command: job.argv.join(" "),
          exitCode: 0,
          timedOut: false,
          head: "stored output",
          moreLines: 0,
          logPath: "/logs/original.log",
          waitedMs: 0,
          durationMs: 20,
          reused: {
            at: 1_700_000_000_000,
            callerRef: "node:16846",
            logPath: "/logs/original.log",
            durationMs: 252_000,
          },
        };
      },
    };
    const { h } = await setUp(true, queue);
    const result = await h.call("run_check", { command: "pnpm test", force: true });
    expect(jobs[0]).toMatchObject({
      force: true,
      priority: "adhoc",
      callerRef: expect.stringMatching(/^thread:/),
    });
    expect(resultText(result)).toContain("reused: pnpm test");
    expect(resultText(result)).toContain("node:16846");
    expect(resultText(result)).toContain("Rerun with force: true");
    expect(result.details).toMatchObject({
      reused: { callerRef: "node:16846", durationMs: 252_000 },
    });
  });

  it("reports a failing command as fail with its output", async () => {
    const { h } = await setUp();
    const result = await h.call("run_check", {
      command: "node -e 'console.error(\"boom\"); process.exit(1)'",
    });
    expect(result.isError).toBe(false);
    expect(resultText(result)).toMatch(/^fail: .*exit 1/);
    expect(resultText(result)).toContain("boom");
  });

  it("refuses a chained command", async () => {
    const { h } = await setUp();
    const result = await h.call("run_check", { command: "pnpm test && pnpm lint" });
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("one command");
  });

  it("refuses outside a Build node", async () => {
    const { h } = await setUp(false);
    const result = await h.call("run_check", { command: "node -v" });
    expect(result.isError).toBe(true);
  });
});
