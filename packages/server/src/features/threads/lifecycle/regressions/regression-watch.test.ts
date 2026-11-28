/**
 * Tree workflow U5: which scopes are due, and the watcher through a real server and Harness on
 * temp SQLite. A pass is recorded once and not rerun; a failure reopens the node that broke it.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreadDocs } from "../../thread-docs";
import type { GateRun } from "@/features/checks/gate";
import { type CommitSha, isCommitSha } from "@/lib/git/commit-sha";
import { type Booted, complete, headLedTesting } from "../head-led-testing";
import { dueScopes, lastPassAt, watchRegressions } from "./regression-watch";

const ctx = BACKGROUND_CONTEXT;
const { setUp, tearDown, boot, feature } = headLedTesting("regress");

beforeEach(setUp);
afterEach(tearDown);

function sha(digit: string): CommitSha {
  const value = digit.repeat(40);
  if (!isCommitSha(value)) throw new Error(`not a sha: ${value}`);
  return value;
}

const TIP = sha("f");
const LANDED = sha("1");
const PASS: GateRun = { result: "pass", failed: [], passed: ["pnpm test"] };
const FAIL: GateRun = {
  result: "fail",
  failed: [
    { command: "pnpm test", outcome: "fail", exitCode: 1, head: "FAIL x", logPath: "/l/x.log" },
  ],
  passed: [],
};

const docOf = (booted: Booted, id: string): ThreadDoc => {
  const doc = booted.threads.projection().thread(id)?.doc;
  if (doc === undefined) throw new Error(`no thread ${id}`);
  return doc;
};

async function edit(booted: Booted, id: string, change: (row: ThreadDoc) => void) {
  const thread = booted.threads.projection().thread(id);
  if (thread === undefined) throw new Error(`no thread ${id}`);
  await booted.server.harness.commit(async (tx) => {
    change(await tx.doc(ThreadDocs, id, thread.doc));
  }, ctx);
}

/** A HEAD-led tree whose Child landed and whose Area is Done. */
async function doneArea(booted: Booted) {
  const tree = await feature(booted);
  await edit(booted, tree.child, (row) => {
    row.build = { branch: "canopy/child", worktree: "/wt/child", startSha: sha("0") };
    row.landing = {
      requestId: "r-child",
      branch: "canopy/feat-x",
      sha: LANDED,
      conflicts: 0,
      files: [],
      toParent: false,
      at: 10,
    };
  });
  await complete(booted, tree.child);
  await complete(booted, tree.area);
  return tree;
}

function watch(booted: Booted, runAt: (commit: string) => GateRun) {
  const runs: string[] = [];
  const removed: string[] = [];
  const watcher = watchRegressions({
    harness: booted.server.harness,
    projection: booted.threads.projection(),
    treeCheck: {
      run: async ({ commit }) => {
        runs.push(commit);
        return runAt(commit);
      },
      remove: async ({ rootId }) => {
        removed.push(rootId);
      },
    },
    acceptOf: async () => ["pnpm test"],
    tipOf: async () => TIP,
    log: pino({ level: "silent" }),
    context: ctx,
  });
  return { watcher, runs, removed };
}

describe("watchRegressions (U5)", () => {
  it("checks a Done area once at the tip, records the pass, and a restart does not rerun it", async () => {
    const booted = await boot();
    const { area } = await doneArea(booted);

    const first = watch(booted, () => PASS);
    await first.watcher.settled();
    await first.watcher.settled();
    first.watcher.stop();
    expect(first.runs).toEqual([TIP]);
    expect(docOf(booted, area).regressionCheck).toMatchObject({ key: LANDED, result: "pass" });

    const second = watch(booted, () => PASS);
    await second.watcher.settled();
    second.watcher.stop();
    expect(second.runs).toEqual([]);
  });

  it("reopens the node whose landing broke the area, with the failure as its next input", async () => {
    const booted = await boot();
    const { area, child } = await doneArea(booted);

    const { watcher } = watch(booted, (commit) =>
      commit === TIP || commit === LANDED ? FAIL : PASS,
    );
    await watcher.settled();
    await watcher.settled();
    watcher.stop();
    const doc = docOf(booted, child);
    expect(doc.lifecycle).toBe("active");
    expect(doc.rebaseMessage?.text).toContain("`pnpm test` fails since your landing");
    expect(docOf(booted, area).regressionCheck?.result).toBe("fail");
  });

  it("checks the tree at tree done, then removes the check worktree", async () => {
    const booted = await boot();
    const { rootId } = await doneArea(booted);
    await edit(booted, rootId, (row) => {
      row.featureDone = { summary: "done", at: 20 };
    });

    const { watcher, runs, removed } = watch(booted, () => PASS);
    await watcher.settled();
    await watcher.settled();
    watcher.stop();
    expect(runs).toEqual([TIP, TIP]);
    expect(removed).toEqual([rootId]);
    expect(docOf(booted, rootId).regressionCheck).toMatchObject({ result: "pass" });
  });

  it("queueTree checks the tree again after a base merge", async () => {
    const booted = await boot();
    const { rootId } = await doneArea(booted);
    const { watcher, runs } = watch(booted, () => PASS);
    await watcher.settled();
    const before = runs.length;
    watcher.queueTree(rootId);
    await watcher.settled();
    watcher.stop();
    expect(runs.length).toBe(before + 1);
    expect(docOf(booted, rootId).regressionCheck?.key).toBe(`base:${TIP}`);
  });
});

describe("dueScopes (U5)", () => {
  it("is empty for a tree with no landings", async () => {
    const booted = await boot();
    const { rootId, area } = await feature(booted);
    await complete(booted, area);
    const threads = booted.threads.projection().threads();
    expect(dueScopes(rootId, threads)).toEqual([]);
    expect(lastPassAt(threads)).toBe(0);
  });
});
