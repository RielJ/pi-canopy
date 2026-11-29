import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFixture, tempDir, type Fixture } from "@/features/build/testing/git-fixture";
import {
  createLandingLocks,
  type LandingLocks,
  type LandingTarget,
  landingTargetOf,
  landNode,
  mergeTip,
  type Regate,
} from "./landing";

const FEATURE = "canopy/feat-oauth";

let root: string;
let repo: Fixture;
let target: LandingTarget;
let locks: LandingLocks;

beforeEach(async () => {
  root = await tempDir("canopy-land-");
  repo = await createFixture(join(root, "repo"));
  await repo.write("shared.txt", "one\ntwo\nthree\n");
  repo.commit("base");
  repo.git("branch", FEATURE, "main");
  target = { repoPath: repo.path, branch: FEATURE };
  locks = createLandingLocks();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const tip = () => repo.git("rev-parse", FEATURE).trim();

/** A node worktree cut from the feature branch, with one commit writing `file`. */
async function node(name: string, file: string, content: string): Promise<Fixture> {
  const path = join(root, "worktrees", name);
  repo.git("worktree", "add", "--quiet", "-b", name, path, FEATURE);
  const worktree = await createFixture(path, { existing: true });
  await worktree.write(file, content);
  worktree.commit(`${name} work`);
  return worktree;
}

const passes = async (): Promise<Regate<string>> => ({ ok: true, record: "pass" });

async function finish(worktree: Fixture, regate = passes) {
  const merged = await mergeTip({ worktree: worktree.path, target });
  if (merged.kind !== "merged") throw new Error(`merge: ${merged.kind}`);
  return landNode({ worktree: worktree.path, target, mergedTip: merged.tip, locks, regate });
}

describe("landingTargetOf", () => {
  const build = { branch: "pi-canopy/a", worktree: "/w", startSha: "s" };
  const repo = { path: "/r", baseBranch: FEATURE, baseSha: "b" };
  const featureRoot = { featureBranch: FEATURE, repo };

  it("is the root's feature branch for a Build node", () => {
    expect(landingTargetOf({ build }, featureRoot)).toEqual({
      repoPath: "/r",
      branch: FEATURE,
    });
  });

  it("is undefined without a build, a feature branch, or when the node builds on that branch", () => {
    expect(landingTargetOf({}, featureRoot)).toBeUndefined();
    expect(landingTargetOf({ build }, { repo })).toBeUndefined();
    expect(landingTargetOf({ build: { ...build, branch: FEATURE } }, featureRoot)).toBeUndefined();
  });
});

describe("U4a landing", () => {
  it("fast-forwards the tree branch on a clean finish, with no regate", async () => {
    const a = await node("a", "a.txt", "a\n");
    let regates = 0;
    const landed = await finish(a, async () => {
      regates += 1;
      return { ok: true, record: "pass" };
    });
    expect(landed).toEqual({ kind: "landed", sha: a.git("rev-parse", "HEAD").trim() });
    expect(tip()).toBe(a.git("rev-parse", "HEAD").trim());
    expect(regates).toBe(0);
  });

  it("merges a tip that moved before finish, so the landing contains both nodes", async () => {
    const a = await node("a", "a.txt", "a\n");
    const b = await node("b", "b.txt", "b\n");
    await finish(a);
    const landed = await finish(b);
    expect(landed.kind).toBe("landed");
    expect(repo.git("show", `${FEATURE}:a.txt`)).toBe("a\n");
    expect(repo.git("show", `${FEATURE}:b.txt`)).toBe("b\n");
  });

  it("leaves a conflict mid-merge in the node's worktree, and the branch does not move", async () => {
    const a = await node("a", "shared.txt", "one\nA\nthree\n");
    const b = await node("b", "shared.txt", "one\nB\nthree\n");
    await finish(a);
    const before = tip();
    const merged = await mergeTip({ worktree: b.path, target });
    expect(merged).toEqual({ kind: "conflict", tip: before, files: ["shared.txt"] });
    expect(b.git("rev-parse", "--verify", "--quiet", "MERGE_HEAD").trim()).toBe(before);
    expect(tip()).toBe(before);
  });

  it("concludes a resolved merge with nothing left to commit, then lands", async () => {
    const a = await node("a", "shared.txt", "one\nA\nthree\n");
    const b = await node("b", "shared.txt", "one\nB\nthree\n");
    await finish(a);
    const landedA = tip();
    await mergeTip({ worktree: b.path, target });
    // Keep B's side exactly: the index matches HEAD, so `git status` shows nothing to commit.
    b.git("checkout", "--ours", "shared.txt");
    b.git("add", "shared.txt");
    expect(b.git("status", "--porcelain").trim()).toBe("");
    const again = await mergeTip({ worktree: b.path, target });
    expect(again).toEqual({ kind: "merged", tip: landedA });
    expect(await finish(b)).toMatchObject({ kind: "landed" });
    expect(repo.git("merge-base", "--is-ancestor", landedA, FEATURE)).toBeDefined();
  });

  it("reports a merge still unresolved on the next finish as the same conflict", async () => {
    const a = await node("a", "shared.txt", "one\nA\nthree\n");
    const b = await node("b", "shared.txt", "one\nB\nthree\n");
    await finish(a);
    await mergeTip({ worktree: b.path, target });
    const again = await mergeTip({ worktree: b.path, target });
    expect(again).toEqual({ kind: "conflict", tip: tip(), files: ["shared.txt"] });
  });

  it("always regates when the tip moved during the gate, and lands the merge", async () => {
    const a = await node("a", "a.txt", "a\n");
    const b = await node("b", "b.txt", "b\n");
    const merged = await mergeTip({ worktree: b.path, target });
    if (merged.kind !== "merged") throw new Error("merge");
    // A lands while B's gate runs.
    await finish(a);
    let regates = 0;
    const landed = await landNode({
      worktree: b.path,
      target,
      mergedTip: merged.tip,
      locks,
      regate: async () => {
        regates += 1;
        return { ok: true, record: "rerun" };
      },
    });
    expect(regates).toBe(1);
    expect(landed).toEqual({ kind: "landed", sha: tip(), regate: "rerun" });
    expect(repo.git("show", `${FEATURE}:a.txt`)).toBe("a\n");
  });

  it("does not move the branch when the regate fails", async () => {
    const a = await node("a", "a.txt", "a\n");
    const b = await node("b", "b.txt", "b\n");
    const merged = await mergeTip({ worktree: b.path, target });
    if (merged.kind !== "merged") throw new Error("merge");
    await finish(a);
    const before = tip();
    const landed = await landNode({
      worktree: b.path,
      target,
      mergedTip: merged.tip,
      locks,
      regate: async () => ({ ok: false, record: "fail" }),
    });
    expect(landed).toEqual({ kind: "regate_failed", record: "fail" });
    expect(tip()).toBe(before);
  });

  it("lands two finishes at once in turn, both with no retry", async () => {
    const a = await node("a", "a.txt", "a\n");
    const b = await node("b", "b.txt", "b\n");
    const both = await Promise.all([finish(a), finish(b)]);
    expect(both.map((each) => each.kind)).toEqual(["landed", "landed"]);
    expect(repo.git("show", `${FEATURE}:a.txt`)).toBe("a\n");
    expect(repo.git("show", `${FEATURE}:b.txt`)).toBe("b\n");
  });

  it("releases the lock after a conflict found under it", async () => {
    const a = await node("a", "shared.txt", "one\nA\nthree\n");
    const b = await node("b", "shared.txt", "one\nB\nthree\n");
    const c = await node("c", "c.txt", "c\n");
    const merged = await mergeTip({ worktree: b.path, target });
    if (merged.kind !== "merged") throw new Error("merge");
    await finish(a);
    const landed = await landNode({
      worktree: b.path,
      target,
      mergedTip: merged.tip,
      locks,
      regate: passes,
    });
    expect(landed).toMatchObject({ kind: "conflict", files: ["shared.txt"] });
    expect((await finish(c)).kind).toBe("landed");
  });

  it("refuses to move a branch that is checked out somewhere", async () => {
    const a = await node("a", "a.txt", "a\n");
    repo.git("switch", "--quiet", FEATURE);
    const before = tip();
    const landed = await finish(a);
    expect(landed).toEqual({ kind: "checked_out", path: repo.path });
    expect(tip()).toBe(before);
  });

  // Tree-roles O2: an idle HEAD building on its feature branch holds it in its own worktree.
  async function headWorktree(): Promise<Fixture> {
    const path = join(root, "worktrees", "head");
    repo.git("worktree", "add", "--quiet", path, FEATURE);
    return createFixture(path, { existing: true });
  }

  async function finishInPlace(worktree: Fixture, holder: string) {
    const merged = await mergeTip({ worktree: worktree.path, target });
    if (merged.kind !== "merged") throw new Error(`merge: ${merged.kind}`);
    return landNode({
      worktree: worktree.path,
      target,
      mergedTip: merged.tip,
      locks,
      regate: passes,
      inPlace: (path) => path === holder,
    });
  }

  it("lands into a clean worktree named in inPlace with a fast-forward, so its files follow", async () => {
    const head = await headWorktree();
    const a = await node("a", "a.txt", "a\n");
    const landed = await finishInPlace(a, head.path);
    expect(landed).toEqual({ kind: "landed", sha: a.git("rev-parse", "HEAD").trim() });
    expect(tip()).toBe(a.git("rev-parse", "HEAD").trim());
    expect(head.git("status", "--porcelain")).toBe("");
    expect(head.git("show", "HEAD:a.txt")).toBe("a\n");
  });

  it("refuses while the inPlace worktree has uncommitted changes", async () => {
    const head = await headWorktree();
    await head.write("wip.txt", "wip\n");
    const a = await node("a", "a.txt", "a\n");
    const before = tip();
    expect(await finishInPlace(a, head.path)).toEqual({ kind: "checked_out", path: head.path });
    expect(tip()).toBe(before);
  });
});
