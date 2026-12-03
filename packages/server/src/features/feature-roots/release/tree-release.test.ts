import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestRepo, type TestRepo } from "@/features/threads/testing";
import { type ReleaseMilestone, type ReleaseProjection, watchTreeReleases } from "./tree-release";

let dir: string;
let repo: TestRepo;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-tree-release-")));
  repo = await createTestRepo(join(dir, "repo"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function head(id: string, fields: Partial<ThreadDoc>): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "head",
    title: `Tree ${id}`,
    rootId: id,
    parentId: null,
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...fields,
  });
}

/** Two trees of one driver: B waits for A. A projection change calls the listeners. */
function world() {
  repo.git("branch", "canopy/feat-a");
  repo.git("branch", "canopy/feat-b");
  const repoRef = { path: repo.path, baseBranch: "main", baseSha: repo.git("rev-parse", "HEAD") };
  const docs = new Map<string, ThreadDoc>([
    ["a", head("a", { featureBranch: "canopy/feat-a", featureBase: "main", repo: repoRef })],
    [
      "b",
      head("b", {
        featureBranch: "canopy/feat-b",
        featureBase: "main",
        repo: repoRef,
        waitsOn: ["a"],
      }),
    ],
  ]);
  const listeners = new Set<() => void>();
  const projection: ReleaseProjection = {
    ready: async () => {},
    thread: (id) => {
      const doc = docs.get(id);
      return doc === undefined ? undefined : { id, doc };
    },
    threads: () => [...docs].map(([id, doc]) => ({ id, doc })),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const put = (id: string, doc: ThreadDoc) => {
    docs.set(id, doc);
    for (const listener of listeners) listener();
  };
  const edit = (id: string, change: Partial<ThreadDoc>) => {
    const doc = docs.get(id);
    if (doc === undefined) throw new Error(`no ${id}`);
    put(id, { ...doc, ...change });
  };
  const milestones: ReleaseMilestone[] = [];
  const commits: string[] = [];
  const watcher = watchTreeReleases({
    projection,
    commit: async (rootId) => {
      commits.push(rootId);
      const doc = docs.get(rootId);
      if (doc?.waitsOn === undefined) return false;
      const { waitsOn: _cleared, ...rest } = doc;
      put(rootId, { ...rest, released: { at: 5 } });
      return true;
    },
    milestone: async (input) => {
      milestones.push(input);
    },
    log: pino({ level: "silent" }),
  });
  return { docs, edit, milestones, commits, watcher };
}

/** A commit on main, as a merge of the blocker into base leaves it. */
async function advanceMain(name: string): Promise<string> {
  await writeFile(join(repo.path, name), `${name}\n`);
  repo.git("add", "-A");
  repo.git("commit", "--quiet", "--no-gpg-sign", "-m", name);
  return repo.git("rev-parse", "main");
}

describe("tree release (multi-tree Grow FR-W5 to FR-W7)", () => {
  it("waits while the blocker is open, then moves the branch to base and clears waitsOn", async () => {
    const w = world();
    await w.watcher.settled();
    expect(w.commits).toEqual([]);
    expect(w.docs.get("b")?.waitsOn).toEqual(["a"]);

    const tip = await advanceMain("a.txt");
    w.edit("a", { mergeState: "merged" });
    await vi.waitFor(() => expect(w.docs.get("b")?.waitsOn).toBeUndefined());
    expect(w.docs.get("b")?.released).toEqual({ at: 5 });
    expect(repo.git("rev-parse", "canopy/feat-b")).toBe(tip);
    expect(w.milestones).toEqual([{ rootId: "b", event: "released" }]);

    // A repeat pass finds no waitsOn and does nothing.
    w.edit("a", { title: "Tree a, renamed" });
    await w.watcher.settled();
    expect(w.commits).toEqual(["b"]);
    w.watcher.stop();
  });

  it("fast-forwards a branch that is checked out in a worktree", async () => {
    const w = world();
    const wt = join(dir, "wt-b");
    repo.git("worktree", "add", "--quiet", wt, "canopy/feat-b");
    const tip = await advanceMain("a.txt");
    w.edit("a", { mergeState: "merged" });
    await vi.waitFor(() => expect(w.docs.get("b")?.waitsOn).toBeUndefined());
    expect(repo.git("-C", wt, "rev-parse", "HEAD")).toBe(tip);
    w.watcher.stop();
  });

  it("leaves a branch with commits of its own waiting and says so once", async () => {
    const w = world();
    repo.git("checkout", "--quiet", "canopy/feat-b");
    await writeFile(join(repo.path, "b.txt"), "b\n");
    repo.git("add", "-A");
    repo.git("commit", "--quiet", "--no-gpg-sign", "-m", "b by hand");
    repo.git("checkout", "--quiet", "main");
    await advanceMain("a.txt");
    w.edit("a", { mergeState: "merged" });
    await vi.waitFor(() => expect(w.milestones).toHaveLength(1));
    w.edit("a", { title: "again" });
    await w.watcher.settled();
    expect(w.milestones).toEqual([
      {
        rootId: "b",
        event: "release_failed",
        reason: "canopy/feat-b has commits of its own, so it was not moved to main",
      },
    ]);
    expect(w.docs.get("b")?.waitsOn).toEqual(["a"]);
    expect(w.commits).toEqual([]);
    w.watcher.stop();
  });

  it("reports a closed blocker once and keeps the tree waiting (FR-W6)", async () => {
    const w = world();
    w.edit("a", {
      closed: {
        outcome: "abandoned",
        reason: null,
        at: 2,
        requestId: "close",
        prior: { rootArchived: false, driver: null, tasks: [], autoStart: [] },
      },
    });
    await vi.waitFor(() => expect(w.milestones).toHaveLength(1));
    w.edit("a", { title: "again" });
    await w.watcher.settled();
    expect(w.milestones).toEqual([
      { rootId: "b", event: "blocked", blockers: [{ rootId: "a", title: "Tree a" }] },
    ]);
    expect(w.docs.get("b")?.waitsOn).toEqual(["a"]);
    w.watcher.stop();
  });
});
