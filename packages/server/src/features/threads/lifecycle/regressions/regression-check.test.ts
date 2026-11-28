import type { GateFailure } from "@pi-canopy/shared/gate/gate";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import type { GateRun } from "@/features/checks/gate";
import { type CommitSha, isCommitSha } from "@/lib/git/commit-sha";
import { type ScopeThread, checkScope, inArea, landingsSince } from "./regression-check";

const ROOT = "root";

function sha(digit: string): CommitSha {
  const value = digit.repeat(40);
  if (!isCommitSha(value)) throw new Error(`not a sha: ${value}`);
  return value;
}

function thread(id: string, fields: Partial<ThreadDoc>): ScopeThread {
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

const BUILD = { branch: "canopy/x", worktree: "/wt/x", startSha: sha("0") };

/** A Build node under `parentId` that landed `landSha` at `at`. */
function landed(id: string, parentId: string, landSha: string, at: number): ScopeThread {
  return thread(id, {
    parentId,
    build: BUILD,
    landing: {
      requestId: `r-${id}`,
      branch: "canopy/feat",
      sha: landSha,
      conflicts: 0,
      files: [],
      toParent: false,
      at,
    },
  });
}

// root > area > (a, b, c), landed in that order; root > other > d
const threads: ScopeThread[] = [
  thread(ROOT, { kind: "head", parentId: null, lifecycle: "active", lead: "head" }),
  thread("area", { mode: "discuss" }),
  landed("a", "area", sha("1"), 10),
  landed("b", "area", sha("2"), 20),
  landed("c", "area", sha("3"), 30),
  thread("other", { mode: "discuss" }),
  landed("d", "other", sha("4"), 5),
];

const failure: GateFailure = {
  command: "pnpm test b",
  outcome: "fail",
  exitCode: 1,
  head: "FAIL b.test.ts",
  logPath: "/logs/b.log",
};

const PASS: GateRun = { result: "pass", failed: [], passed: ["pnpm test"] };
const FAIL: GateRun = { result: "fail", failed: [failure], passed: [] };

/** The tree check could not run the commands, e.g. vitest's config failed to load (thread 860). */
const ENV: GateRun = {
  result: "env",
  failed: [
    {
      command: "pnpm test b",
      outcome: "env",
      exitCode: 1,
      head: "Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@rolldown/plugin-babel'",
      logPath: "/logs/b.log",
    },
  ],
  passed: [],
};

function setUp(options: { failsAt?: ReadonlySet<string>; tipFails: boolean; tipRun?: GateRun }) {
  const runs: { commit: string; accept: readonly string[] }[] = [];
  const woken: { threadId: string; requestId: string; text: string }[] = [];
  const tip = sha("f");
  const check = (scope: Parameters<typeof checkScope>[0]["scope"], lastPassAt = 0) =>
    checkScope({
      scope,
      threads,
      rootId: ROOT,
      tip,
      lastPassAt,
      deps: {
        acceptOf: async ({ id }) => [`pnpm test ${id}`],
        run: async (input) => {
          runs.push(input);
          if (input.commit === tip) return options.tipRun ?? (options.tipFails ? FAIL : PASS);
          return options.failsAt?.has(input.commit) ? FAIL : PASS;
        },
        wake: async (input) => {
          woken.push(input);
        },
      },
    });
  return { check, runs, woken, tip };
}

describe("checkScope (U5)", () => {
  it("runs the area's accept commands once at the tip, and a pass sends no input", async () => {
    const t = setUp({ tipFails: false });
    expect(await t.check({ kind: "area", areaId: "area" })).toEqual({ kind: "pass" });
    expect(t.runs).toEqual([
      { commit: t.tip, accept: ["pnpm test a", "pnpm test b", "pnpm test c"] },
    ]);
    expect(t.woken).toEqual([]);
  });

  it("at tree done, runs every Done node's commands once", async () => {
    const t = setUp({ tipFails: false });
    await t.check({ kind: "tree" });
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]?.accept).toHaveLength(4);
  });

  it("wakes the node whose landing introduced the failure, with the delta", async () => {
    const t = setUp({ tipFails: true, failsAt: new Set([sha("2"), sha("3")]) });
    expect(await t.check({ kind: "area", areaId: "area" }, 6)).toEqual({
      kind: "woke",
      threadId: "b",
      owner: true,
    });
    expect(t.woken).toHaveLength(1);
    expect(t.woken[0]?.text).toContain("`pnpm test b` fails since your landing 2222222");
    expect(t.woken[0]?.text).toContain("FAIL b.test.ts");
    expect(t.woken[0]?.text).toContain("tree_sync");
    // Bisect reruns only the failing command.
    expect(t.runs.slice(1).every((run) => run.accept.join() === "pnpm test b")).toBe(true);
  });

  it("sends a failure no single landing explains to the lowest common parent", async () => {
    const t = setUp({ tipFails: true, failsAt: new Set() });
    // Since time 6: landings a, b, c, all under `area`.
    expect(await t.check({ kind: "tree" }, 6)).toEqual({
      kind: "woke",
      threadId: "area",
      owner: false,
    });
    expect(t.woken[0]?.text).toContain("no single landing broke it");
    expect(t.woken[0]?.text).toContain("Suspects: a, b, c");
  });

  it("sends it to the root when the suspects span areas", async () => {
    const t = setUp({ tipFails: true, failsAt: new Set() });
    expect(await t.check({ kind: "tree" }, 0)).toMatchObject({ threadId: ROOT, owner: false });
  });

  it("wakes no node when the environment, not the code, failed", async () => {
    const t = setUp({ tipFails: true, tipRun: ENV, failsAt: new Set([sha("2")]) });
    expect(await t.check({ kind: "tree" }, 6)).toEqual({ kind: "env" });
    expect(t.woken).toEqual([]);
    // No bisect: an environment failure says nothing about any landing.
    expect(t.runs).toHaveLength(1);
  });

  it("does nothing when the scope has no accept commands", async () => {
    const t = setUp({ tipFails: true });
    expect(await t.check({ kind: "area", areaId: "a" })).toEqual({ kind: "nothing" });
    expect(t.runs).toEqual([]);
  });
});

describe("scope helpers (U5)", () => {
  it("inArea is the area's subtree, without the area", () => {
    expect(inArea(threads, "area").map(({ id }) => id)).toEqual(["a", "b", "c"]);
  });

  it("landingsSince is oldest first after the given time", () => {
    expect(landingsSince(threads, 6).map(({ nodeId }) => nodeId)).toEqual(["a", "b", "c"]);
    expect(landingsSince(threads, 0).map(({ nodeId }) => nodeId)).toEqual(["d", "a", "b", "c"]);
  });
});
