import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JournalEntry } from "@pi-canopy/shared/journal/journal";
import type { Plan, PlanBranch } from "@pi-canopy/shared/threads/plan";
import { afterEach, describe, expect, it } from "vitest";
import {
  changedPaths,
  createOwnsGuard,
  nodeOwns,
  type OwnsNode,
  type OwnsView,
  ownsHits,
  ownsWarning,
  parseStatus,
  repoPath,
  statusRecords,
  treeOwners,
} from "./owns-guard";

function branch(key: string, owns: string[]): PlanBranch {
  return { key, title: key, brief: "Do it.", mode: "build", dependsOn: [], tags: [], owns };
}

function launched(id: string, branches: PlanBranch[], threadIds: Record<string, string>): Plan {
  return {
    id,
    threadId: "r",
    toolCallId: "call",
    taskId: "task",
    state: "launched",
    branches,
    launched: { requestId: "req", threadIds },
    createdAt: 1,
    updatedAt: 1,
  };
}

function node(id: string, parentId: string | null, planId?: string): OwnsNode {
  return {
    id,
    rootId: "r",
    parentId,
    lifecycle: "active",
    archived: false,
    ...(planId === undefined ? {} : { planId }),
  };
}

// r ─ a (owns src) ─┬ c (self, owns src/c)
//                   ├ s (owns src/s, docs/s.md)
//                   └ d (owns src/d, completed)
const threads: OwnsNode[] = [
  node("r", null),
  node("a", "r", "p1"),
  node("c", "a", "p2"),
  node("s", "a", "p2"),
  { ...node("d", "a", "p2"), lifecycle: "completed" },
];
const plans = [
  launched("p1", [branch("b1", ["src"])], { b1: "a" }),
  launched(
    "p2",
    [branch("b1", ["src/c"]), branch("b2", ["src/s", "docs/s.md"]), branch("b3", ["src/d"])],
    { b1: "c", b2: "s", b3: "d" },
  ),
];
const view: OwnsView = {
  thread: (id) => threads.find((thread) => thread.id === id),
  members: (rootId) => threads.filter((thread) => thread.rootId === rootId),
  plan: (id) => plans.find((plan) => plan.id === id),
};

describe("nodeOwns", () => {
  it("lists live non-ancestor owners, without the node itself", () => {
    expect(nodeOwns(view, "c")).toEqual({
      rootId: "r",
      own: ["src/c"],
      others: [
        { ownerId: "s", path: "src/s" },
        { ownerId: "s", path: "docs/s.md" },
      ],
    });
  });

  it("is undefined for an unknown thread", () => {
    expect(nodeOwns(view, "zz")).toBeUndefined();
  });

  it("adds the paths a parent granted after Launch, shared with their running owner", () => {
    const granted: OwnsView = {
      ...view,
      thread: (id) => {
        const found = view.thread(id);
        return id === "c" && found !== undefined
          ? { ...found, ownsGranted: ["src/s", "src/new"] }
          : found;
      },
    };
    expect(nodeOwns(granted, "c")?.own).toEqual(["src/c", "src/s", "src/new"]);
    // A node no plan created can be granted paths too.
    const unplanned: OwnsView = {
      ...view,
      thread: (id) => (id === "x" ? { ...node("x", "a"), ownsGranted: ["lib"] } : view.thread(id)),
    };
    expect(nodeOwns(unplanned, "x")?.own).toEqual(["lib"]);
  });
});

describe("treeOwners", () => {
  it("lists every owner in the tree, Done nodes included, and skips archived ones", () => {
    expect(treeOwners(view, "r")).toEqual([
      { ownerId: "a", path: "src" },
      { ownerId: "c", path: "src/c" },
      { ownerId: "s", path: "src/s" },
      { ownerId: "s", path: "docs/s.md" },
      { ownerId: "d", path: "src/d" },
    ]);
    const archived: OwnsView = {
      ...view,
      members: (rootId) =>
        view.members(rootId).map((n) => (n.id === "d" ? { ...n, archived: true } : n)),
    };
    expect(treeOwners(archived, "r").map((owner) => owner.ownerId)).not.toContain("d");
  });
});

describe("ownsHits with granted paths", () => {
  it("a granted path is shared: a write by either owner warns the other", () => {
    const granted: OwnsView = {
      ...view,
      thread: (id) => {
        const found = view.thread(id);
        return id === "c" && found !== undefined ? { ...found, ownsGranted: ["src/s"] } : found;
      },
      members: (rootId) =>
        view.members(rootId).map((n) => (n.id === "c" ? { ...n, ownsGranted: ["src/s"] } : n)),
    };
    expect(ownsHits(nodeOwns(granted, "c")!, ["src/s/x.ts", "src/c/y.ts"])).toEqual([
      { path: "src/s/x.ts", ownerId: "s" },
    ]);
    expect(ownsHits(nodeOwns(granted, "s")!, ["src/s/x.ts", "docs/s.md"])).toEqual([
      { path: "src/s/x.ts", ownerId: "c" },
    ]);
    // Once the other owner is Done, the shared path is the grantee's alone.
    const settled: OwnsView = {
      ...granted,
      members: (rootId) =>
        granted
          .members(rootId)
          .map((n) => (n.id === "s" ? { ...n, lifecycle: "completed" as const } : n)),
    };
    expect(ownsHits(nodeOwns(settled, "c")!, ["src/s/x.ts"])).toEqual([]);
  });
});

describe("ownsHits", () => {
  it("warns only for paths in another live node's owns", () => {
    const hits = ownsHits(nodeOwns(view, "c") ?? { own: [], others: [] }, [
      "src/c/a.ts",
      "src/s/b.ts",
      "src/s/b.ts",
      "docs/s.md",
      "src/a.ts",
      "src/sx.ts",
      "package.json",
      "src/d/x.ts",
    ]);
    expect(hits).toEqual([
      { path: "src/s/b.ts", ownerId: "s" },
      { path: "docs/s.md", ownerId: "s" },
    ]);
  });

  it("U7: a path handed to a node this node spawned warns; a planned child's path does not", () => {
    // `k` was spawned by `a` (its plan's proposer is `a`) and owns src/k, inside a's src.
    const spawned = { ...launched("p3", [branch("b1", ["src/k"])], { b1: "k" }), threadId: "a" };
    const k = node("k", "a", "p3");
    const withSpawn: OwnsView = {
      thread: (id) => (id === "k" ? k : view.thread(id)),
      members: (rootId) => [...view.members(rootId), k],
      plan: (id) => (id === "p3" ? spawned : view.plan(id)),
    };
    const owns = nodeOwns(withSpawn, "a");
    expect(owns?.handed).toEqual([{ ownerId: "k", path: "src/k" }]);
    expect(
      ownsHits(owns ?? { own: [], others: [] }, ["src/k/x.ts", "src/c/x.ts", "src/a.ts"]),
    ).toEqual([{ path: "src/k/x.ts", ownerId: "k" }]);

    const done: OwnsView = {
      ...withSpawn,
      members: (rootId) => [...view.members(rootId), { ...k, lifecycle: "completed" }],
    };
    expect(nodeOwns(done, "a")?.handed).toBeUndefined();
  });

  it("names the owner in the warning", () => {
    const text = ownsWarning([{ path: "src/s/b.ts", ownerId: "s" }], (id) => `#${id}`);
    expect(text).toContain("src/s/b.ts: node #s owns it");
  });
});

describe("repoPath", () => {
  it("makes paths repository-relative and drops ones outside", () => {
    expect(repoPath("/w", "src/a.ts")).toBe("src/a.ts");
    expect(repoPath("/w", "/w/src/a.ts")).toBe("src/a.ts");
    expect(repoPath("/w", "../x/a.ts")).toBeUndefined();
    expect(repoPath("/w", "/elsewhere/a.ts")).toBeUndefined();
  });
});

describe("parseStatus", () => {
  it("reads v2 records, skipping a rename's original path", () => {
    const stdout = [
      "1 .M N... 100644 100644 100644 aaa aaa src/a b.ts",
      "2 R. N... 100644 100644 100644 aaa aaa R100 new.ts",
      "old.ts",
      "? other/x",
    ].join("\0");
    expect([...parseStatus(stdout).keys()]).toEqual(["src/a b.ts", "new.ts", "other/x"]);
  });
});

describe("statusRecords in a real repository", () => {
  let dir = "";
  afterEach(async () => {
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });

  const run = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });

  it("reports files a command created, renamed or first changed", async () => {
    dir = await mkdtemp(join(tmpdir(), "owns-guard-"));
    run("init", "-q");
    await writeFile(join(dir, "a.ts"), "a\n");
    await writeFile(join(dir, "b.ts"), "b\n");
    run("add", ".");
    run("commit", "-q", "--no-gpg-sign", "-m", "init");
    // Dirty before the command: the first record starts with a space in porcelain v1.
    await writeFile(join(dir, "a.ts"), "a2\n");

    const before = await statusRecords(dir);
    expect(before !== undefined && [...before.keys()]).toEqual(["a.ts"]);

    await mkdir(join(dir, "other"));
    await writeFile(join(dir, "other", "x"), "\n");
    run("mv", "b.ts", "c.ts");
    const after = await statusRecords(dir);

    expect(changedPaths(before ?? new Map(), after ?? new Map()).sort()).toEqual([
      "c.ts",
      "other/x",
    ]);
  });
});

describe("createOwnsGuard", () => {
  let dir = "";
  afterEach(async () => {
    if (dir !== "") await rm(dir, { recursive: true, force: true });
  });

  async function setup() {
    dir = await mkdtemp(join(tmpdir(), "owns-guard-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const entries: JournalEntry[] = [];
    const guard = createOwnsGuard({
      owns: (threadId) => nodeOwns(view, threadId),
      shortId: (id) => `#${id}`,
      append: async (entry) => entries.push(entry),
      now: () => 5,
    });
    return { guard, entries, call: { key: "c/1", threadId: "c", worktree: dir } };
  }

  it("warns on a write into another node's owns and queues the owner's notice", async () => {
    const { guard, entries, call } = await setup();
    const warning = await guard.after({ ...call, path: join(dir, "src/s/b.ts") });
    expect(warning).toContain("src/s/b.ts: node #s owns it");
    expect(entries).toEqual([
      {
        id: "owner-notice/c/1/src/s/b.ts",
        rootId: "r",
        nodeId: "c",
        at: 5,
        type: "owner-notice",
        path: "src/s/b.ts",
        ownerId: "s",
        text: "Node #c changed src/s/b.ts (your owns).",
      },
    ]);
  });

  it("stays quiet for its own and unowned paths", async () => {
    const { guard, entries, call } = await setup();
    expect(await guard.after({ ...call, path: "src/c/a.ts" })).toBeUndefined();
    expect(await guard.after({ ...call, path: "package.json" })).toBeUndefined();
    expect(entries).toEqual([]);
  });

  it("reports a file a bash command created in another node's owns", async () => {
    const { guard, entries, call } = await setup();
    await guard.beforeBash(call);
    await mkdir(join(dir, "src/s"), { recursive: true });
    await writeFile(join(dir, "src/s/new.ts"), "\n");
    await writeFile(join(dir, "mine.ts"), "\n");
    expect(await guard.after(call)).toContain("src/s/new.ts: node #s owns it");
    expect(entries.map((entry) => entry.type === "owner-notice" && entry.path)).toEqual([
      "src/s/new.ts",
    ]);
    // The recorded status is used once.
    expect(await guard.after(call)).toBeUndefined();
  });
});
