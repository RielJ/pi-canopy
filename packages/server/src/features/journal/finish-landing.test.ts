import { rm } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { JournalEntrySchema } from "@pi-canopy/shared/journal/journal";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, describe, expect, it } from "vitest";
import { createFixture, type Fixture, tempDir } from "@/features/build/testing/git-fixture";
import type { CheckJob, CheckResult } from "@/features/checks/check-queue";
import { createLandingLocks } from "@/features/feature-roots/merge/landing";
import { needsParent } from "@/features/threads/lifecycle/roll-up/needs-parent";
import {
  openToolHarness,
  resultText,
  type ToolHarness,
} from "@/features/runs/tools/testing/tool-harness";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { conflictLanding, conflictOwners } from "./finish-landing";
import { createFinishTool } from "./finish-tool";

const ctx = BACKGROUND_CONTEXT;
const FEATURE = "canopy/feat";
/** Not "1": the harness's own conversation, the Build node, has that id. */
const ROOT = "root-1";
const ARGS = { summary: "Added the parser", contracts: [], verify: "pnpm test parser" };

/** Roots whose tree upkeep `finish` started (U4b). */
let landed: string[] = [];
let dir: string | undefined;
let h: ToolHarness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

function doc(fields: Partial<ThreadDoc>): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "fork",
    title: "Parser",
    rootId: ROOT,
    parentId: ROOT,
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

function checksPassing() {
  const jobs: CheckJob[] = [];
  return {
    jobs,
    run: async (job: CheckJob): Promise<CheckResult> => {
      jobs.push(job);
      return {
        outcome: "pass",
        command: job.argv.join(" "),
        exitCode: 0,
        timedOut: false,
        head: "",
        moreLines: 0,
        logPath: "/logs/1.log",
        waitedMs: 0,
        durationMs: 1,
      };
    },
  };
}

/**
 * A feature tree: the repo's main checkout on `main`, the tree branch `canopy/feat`, and one Build
 * node whose worktree on `canopy/parser` writes `file`.
 */
async function setUp(file = "src/a/x.ts", content = "export const x = 1;\n") {
  landed = [];
  dir = await tempDir("finish-landing-");
  const repo = await createFixture(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  const baseSha = repo.commit("init");
  repo.git("branch", FEATURE);
  const path = join(dir, "worktrees", "parser");
  repo.git("worktree", "add", "--quiet", "-b", "canopy/parser", path, FEATURE);
  const node = await createFixture(path, { existing: true });
  await node.write(file, content);
  node.commit("parser work");
  const checks = checksPassing();
  h = await openToolHarness({
    dir,
    tools: [
      createFinishTool({
        checks,
        landing: { locks: createLandingLocks(), afterLanding: (rootId) => landed.push(rootId) },
      }),
    ],
  });
  const threadId = String(h.conversation.id);
  await h.harness.commit(async (tx) => {
    await tx.doc(
      ThreadDocs,
      ROOT,
      doc({
        kind: "head",
        parentId: null,
        mode: "discuss",
        featureBranch: FEATURE,
        repo: { path: repo.path, baseBranch: FEATURE, baseSha },
      }),
    );
    await tx.doc(
      ThreadDocs,
      threadId,
      doc({
        build: {
          branch: "canopy/parser",
          worktree: node.path,
          startSha: baseSha,
          requestId: "launch-1",
        },
      }),
    );
  }, ctx);
  return { h, threadId, repo, node, checks };
}

async function row(threadId: string) {
  return ThreadDocSchema.parse(await h?.harness.snapshot(ThreadDocs, threadId, ctx));
}

/** Another node landed `file` on the tree branch first. */
async function otherLanded(repo: Fixture, file: string, content: string) {
  const path = join(dir ?? "", "worktrees", "other");
  repo.git("worktree", "add", "--quiet", "-b", "canopy/other", path, FEATURE);
  const other = await createFixture(path, { existing: true });
  await other.write(file, content);
  const sha = other.commit("other work");
  repo.git("update-ref", `refs/heads/${FEATURE}`, sha);
  return sha;
}

describe("finish lands a feature tree's node (U4a)", () => {
  it("moves the tree branch to the node's commit and records the landing", async () => {
    const { h, threadId, repo, node } = await setUp();
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(false);
    expect(resultText(result)).toContain(`Your work landed on ${FEATURE}.`);
    const head = node.git("rev-parse", "HEAD").trim();
    expect(repo.git("rev-parse", FEATURE).trim()).toBe(head);
    expect((await row(threadId)).landing).toMatchObject({
      requestId: "launch-1",
      branch: FEATURE,
      sha: head,
      conflicts: 0,
      toParent: false,
    });
    // U4b: tree upkeep starts once per landing.
    expect(landed).toEqual([ROOT]);
  });

  it("merges a moved tip before the gate, so the gate sees both nodes", async () => {
    const { h, repo, node, checks } = await setUp();
    const other = await otherLanded(repo, "src/b.ts", "export const b = 1;\n");
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(false);
    expect(repo.git("merge-base", "--is-ancestor", other, FEATURE)).toBe("");
    expect(repo.git("rev-parse", FEATURE).trim()).toBe(node.git("rev-parse", "HEAD").trim());
    // No accept commands on this node, so the gate did not run.
    expect(checks.jobs).toEqual([]);
  });

  it("returns a conflict the node resolves, with the other node's files, and does not land", async () => {
    const { h, threadId, repo } = await setUp("src/shared.ts", "export const v = 'mine';\n");
    const other = await otherLanded(repo, "src/shared.ts", "export const v = 'theirs';\n");
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain(`Merging the latest ${FEATURE} into your worktree`);
    expect(resultText(result)).toContain("src/shared.ts");
    expect(resultText(result)).toContain("This does not use your gate retries (2 tries left).");
    expect(repo.git("rev-parse", FEATURE).trim()).toBe(other);
    const landing = (await row(threadId)).landing;
    expect(landing).toMatchObject({ conflicts: 1, files: ["src/shared.ts"], toParent: false });
    expect(landing?.sha).toBeUndefined();
    expect((await row(threadId)).summary).toBeNull();
    expect(landed).toEqual([]);
  });

  it("lands once the node resolves the conflict and calls finish again", async () => {
    const { h, threadId, repo, node } = await setUp("src/shared.ts", "export const v = 'mine';\n");
    const other = await otherLanded(repo, "src/shared.ts", "export const v = 'theirs';\n");
    await h.call("finish", ARGS);
    await node.write("src/shared.ts", "export const v = 'both';\n");
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(false);
    expect(repo.git("merge-base", "--is-ancestor", other, FEATURE)).toBe("");
    expect(repo.git("show", `${FEATURE}:src/shared.ts`)).toBe("export const v = 'both';\n");
    expect((await row(threadId)).landing).toMatchObject({ conflicts: 0, toParent: false });
  });

  it("aborts the merge and hands the node to its parent after two failed resolutions", async () => {
    const { h, threadId, repo, node } = await setUp("src/shared.ts", "export const v = 'mine';\n");
    await otherLanded(repo, "src/shared.ts", "export const v = 'theirs';\n");
    await h.call("finish", ARGS);
    await h.call("finish", ARGS);
    const third = await h.call("finish", ARGS);
    expect(third.isError).toBe(false);
    expect(resultText(third)).toContain("your work did not land");
    expect(node.git("status", "--porcelain").trim()).toBe("");
    const thread = await row(threadId);
    expect(thread.landing).toMatchObject({ conflicts: 3, toParent: true });
    expect(needsParent(thread)).toBe(true);
  });

  it("does not land when the tree branch is checked out in the main checkout", async () => {
    const { h, threadId, repo, node } = await setUp();
    const before = repo.git("rev-parse", FEATURE).trim();
    repo.git("checkout", "--quiet", FEATURE);
    const result = await h.call("finish", ARGS);
    expect(result.isError).toBe(false);
    expect(resultText(result)).toContain("lands after you are Done");
    expect(repo.git("rev-parse", FEATURE).trim()).toBe(before);
    expect(node.git("rev-parse", "HEAD").trim()).not.toBe(before);
    expect((await row(threadId)).landing).toMatchObject({ skipped: true });
  });
});

describe("conflictLanding", () => {
  const base = { requestId: "r1", branch: FEATURE, files: ["a.ts"], at: 1 };

  it("counts conflicts per launch and goes to the parent after two failed resolutions", () => {
    const first = conflictLanding({ ...base, prior: undefined });
    const second = conflictLanding({ ...base, prior: first });
    const third = conflictLanding({ ...base, prior: second });
    expect([first, second, third].map((r) => [r.conflicts, r.toParent])).toEqual([
      [1, false],
      [2, false],
      [3, true],
    ]);
  });

  it("starts over in a new launch", () => {
    const old = conflictLanding({ ...base, prior: undefined });
    const next = conflictLanding({ ...base, requestId: "r2", prior: { ...old, conflicts: 2 } });
    expect(next.conflicts).toBe(1);
  });
});

describe("conflictOwners", () => {
  const note = (nodeId: string, summary: string, filesChanged: string[]) =>
    JournalEntrySchema.parse({
      id: `${nodeId}-${summary}`,
      rootId: "1",
      nodeId,
      at: 1,
      type: "note",
      note: {
        summary,
        filesChanged,
        filesOutsideOwns: [],
        contracts: [],
        decisions: [],
        gaps: [],
        verify: "none",
      },
    });

  it("names the other nodes whose latest note changed a conflicted file", async () => {
    const entries = [
      note("a", "old", ["x.ts"]),
      note("b", "B work", ["x.ts", "y.ts"]),
      note("a", "A work", ["x.ts"]),
      note("me", "mine", ["x.ts"]),
      note("c", "C work", ["z.ts"]),
    ];
    const owners = await conflictOwners({
      journal: { query: async () => entries },
      rootId: "1",
      nodeId: "me",
      files: ["x.ts", "y.ts"],
      title: async (id) => `Node ${id}`,
    });
    expect(owners).toEqual([
      { nodeId: "a", title: "Node a", summary: "A work", files: ["x.ts"] },
      { nodeId: "b", title: "Node b", summary: "B work", files: ["x.ts", "y.ts"] },
    ]);
  });
});
