import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { GateFailure } from "@pi-canopy/shared/gate/gate";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import type { GateRun } from "@/features/checks/gate";
import { type CommitSha, isCommitSha } from "@/lib/git/commit-sha";
import { type RippleThread, createRippleRerun, rippleText } from "./ripple-rerun";

const TIP = sha("c");
const ROOT = "root-1";

function sha(digit: string): CommitSha {
  const value = digit.repeat(40);
  if (!isCommitSha(value)) throw new Error(`not a sha: ${value}`);
  return value;
}

function thread(id: string, fields: Partial<ThreadDoc>): RippleThread {
  const doc = ThreadDocSchema.parse({
    kind: "fork",
    title: id,
    rootId: ROOT,
    parentId: ROOT,
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "build",
    lifecycle: "completed",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...fields,
  });
  return { id, doc };
}

const BUILD = { branch: "canopy/waiter", worktree: "/wt/waiter", startSha: sha("a") };
const root = thread(ROOT, {
  kind: "head",
  parentId: null,
  featureBranch: "canopy/feat-x",
  repo: { path: "/repo", baseBranch: "main", baseSha: sha("0") },
});
const waiter = thread("waiter", { title: "Waiter", build: BUILD });
const blocker = thread("blocker", { title: "Blocker" });

const failure: GateFailure = {
  command: "pnpm test",
  outcome: "fail",
  exitCode: 1,
  head: "FAIL src/a.test.ts\nexpected 1, got 2",
  logPath: "/logs/a.log",
};

function setUp(options: { accept?: readonly string[]; run?: GateRun; feature?: boolean }) {
  const runs: { commit: string; accept: readonly string[] }[] = [];
  const ripple = createRippleRerun({
    reads: {
      acceptOf: async () => options.accept ?? ["pnpm test"],
      noteOf: async () => ({ summary: "Renamed parse() to parseInput()." }),
    },
    projection: {
      thread: (id) =>
        id === ROOT
          ? options.feature === false
            ? thread(ROOT, { kind: "head" })
            : root
          : undefined,
    },
    treeCheck: {
      run: async ({ commit, accept }) => {
        runs.push({ commit, accept });
        return options.run ?? { result: "pass", failed: [], passed: [...accept] };
      },
    },
    context: BACKGROUND_CONTEXT,
    tipOf: async () => TIP,
  });
  return { ripple, runs };
}

describe("reopen ripple rerun (tree workflow U5)", () => {
  it("passes a dependent whose accept commands pass at the tree tip", async () => {
    const t = setUp({});
    expect(await t.ripple(waiter, [blocker])).toEqual({ kind: "pass" });
    expect(t.runs).toEqual([{ commit: TIP, accept: ["pnpm test"] }]);
  });

  it("fails with the blocker's note and the first error lines", async () => {
    const t = setUp({ run: { result: "fail", failed: [failure], passed: [] } });
    const verdict = await t.ripple(waiter, [blocker]);
    expect(verdict.kind).toBe("fail");
    if (verdict.kind !== "fail") return;
    expect(verdict.text).toContain('"Blocker": Renamed parse() to parseInput().');
    expect(verdict.text).toContain("expected 1, got 2");
    expect(verdict.text).toContain("tree_sync");
  });

  it("skips when nothing ran, so the dependent is not passed unchecked", async () => {
    const t = setUp({ run: { result: "none", failed: [], passed: [] } });
    expect(await t.ripple(waiter, [blocker])).toEqual({ kind: "skip" });
  });

  it("skips a node outside a feature tree, or one with no accept commands", async () => {
    expect(await setUp({ feature: false }).ripple(waiter, [blocker])).toEqual({ kind: "skip" });
    const none = setUp({ accept: [] });
    expect(await none.ripple(waiter, [blocker])).toEqual({ kind: "skip" });
    expect(none.runs).toEqual([]);
  });
});

describe("rippleText", () => {
  it("keeps at most 20 lines of output", () => {
    const head = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n");
    const text = rippleText({
      blockers: [{ doc: { title: "B" }, note: undefined }],
      failure: { ...failure, head },
    });
    expect(text).toContain('- "B" was fixed.');
    expect(text).toContain("line 20");
    expect(text).not.toContain("line 21");
  });
});
