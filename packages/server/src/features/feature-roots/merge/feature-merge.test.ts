import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { CanopyNoticeData } from "@pi-canopy/shared/threads/transcript-entries";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFixture, tempDir, type Fixture } from "@/features/build/testing/git-fixture";
import { IDLE_RUNTIME } from "@/features/threads/lifecycle/derive-status";
import type { ProjectedThread, ProjectionListener } from "@/features/threads/views/projection";
import type { WakeTarget } from "@/features/threads/lifecycle/wake-with-message";
import {
  createFeatureMerge,
  type FeatureMergeOptions,
  type FeatureMergeProjection,
} from "./feature-merge";

const FEATURE = "canopy/feat-oauth";

let root: string;
let repo: Fixture;

beforeEach(async () => {
  root = await tempDir("canopy-fm-");
  repo = await createFixture(join(root, "repo"));
  await repo.write("shared.txt", "one\ntwo\nthree\n");
  repo.commit("base");
  repo.git("branch", FEATURE, "main");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const tip = (ref: string) => repo.git("rev-parse", ref).trim();
const branches = () =>
  repo
    .git("for-each-ref", "--format=%(refname:short)", "refs/heads")
    .split("\n")
    .filter((line) => line !== "")
    .sort();

/** A tiny in-memory projection: thread docs, statuses, and change listeners. */
function fakeProjection() {
  const docs = new Map<string, ThreadDoc>();
  const statuses = new Map<string, ThreadStatus>();
  const listeners = new Set<ProjectionListener>();
  const runtimeChanges: string[] = [];
  const thread = (id: string): ProjectedThread | undefined => {
    const doc = docs.get(id);
    return doc === undefined ? undefined : ({ id, doc } as unknown as ProjectedThread);
  };
  const projection: FeatureMergeProjection = {
    ready: async () => {},
    thread,
    threads: () => [...docs.keys()].map((id) => thread(id)!),
    status: (id) => statuses.get(id),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    runtimeChanged: (id) => runtimeChanges.push(id),
  };
  return {
    projection,
    docs,
    runtimeChanges,
    set(id: string, doc: ThreadDoc, status?: ThreadStatus) {
      docs.set(id, doc);
      if (status !== undefined) statuses.set(id, status);
      for (const listener of listeners) listener({ kind: "upsert", threadId: id });
    },
    async update(id: string, patch: (row: ThreadDoc) => void) {
      const row = structuredClone(docs.get(id)!);
      patch(row);
      docs.set(id, row);
    },
  };
}

/** A feature root as launch writes it: its repo base is the feature branch, nodes fork there. */
function rootDoc(): ThreadDoc {
  return {
    kind: "head",
    rootId: "1",
    parentId: null,
    title: "OAuth",
    repo: { path: repo.path, baseBranch: FEATURE, baseSha: tip(FEATURE) },
    featureOf: "driver",
    featureBranch: FEATURE,
    featureBase: "main",
  } as unknown as ThreadDoc;
}

/** A root from before `featureBase`: the base comes from the Improve root of its driver. */
function legacyRootDoc(): ThreadDoc {
  const { featureBase: _, ...doc } = rootDoc();
  return doc;
}

function improveDocs(): Record<string, ThreadDoc> {
  return {
    driver: { kind: "side_quest", rootId: "improve", parentId: "improve" } as unknown as ThreadDoc,
    improve: {
      kind: "head",
      rootId: "improve",
      parentId: null,
      system: "improve",
      repo: { path: repo.path, baseBranch: "main", baseSha: tip("main") },
    } as unknown as ThreadDoc,
  };
}

function nodeDoc(branch: string, worktree: string): ThreadDoc {
  return {
    kind: "head",
    rootId: "1",
    parentId: null,
    title: branch,
    build: { branch, worktree, startSha: tip(FEATURE) },
  } as unknown as ThreadDoc;
}

/** A node branch off the feature branch with one commit, checked out in its own worktree. */
async function node(name: string, file: string, content: string): Promise<string> {
  repo.git("switch", "--quiet", "-c", name, FEATURE);
  await repo.write(file, content);
  repo.commit(`${name} work`);
  repo.git("switch", "--quiet", "main");
  const worktree = join(root, "data", "worktrees", "1", name.replace("/", "-"));
  repo.git("worktree", "add", "--quiet", worktree, name);
  return worktree;
}

function setup(extra: Pick<FeatureMergeOptions, "owners" | "wake"> = {}) {
  const fake = fakeProjection();
  const notices: { threadId: string; data: CanopyNoticeData }[] = [];
  const service = createFeatureMerge({
    projection: fake.projection,
    dataDir: join(root, "data"),
    updateThread: (id, patch) => fake.update(id, patch),
    notice: async (threadId, data) => {
      notices.push({ threadId, data });
    },
    ...extra,
  });
  fake.set("1", rootDoc());
  return { fake, service, notices };
}

describe("a graft the server did not finish", () => {
  it("keeps the squash record when the server stops after base moved", async () => {
    const fake = fakeProjection();
    let dying = true;
    const service = createFeatureMerge({
      projection: fake.projection,
      dataDir: join(root, "data"),
      // The process dies in the write that would mark the feature merged.
      updateThread: async (id, patch) => {
        const probe = structuredClone(fake.docs.get(id)!);
        patch(probe);
        if (dying && probe.mergeState === "merged") throw new Error("the server stopped");
        await fake.update(id, patch);
      },
      notice: async () => {},
    });
    fake.set("1", rootDoc());
    await service.start();
    const worktree = await node("pi-canopy/a-000002", "a.txt", "a\n");
    fake.set("2", nodeDoc("pi-canopy/a-000002", worktree), { kind: "done" });
    await service.idle();
    const before = tip("main");

    await expect(service.mergeFeature("1")).rejects.toThrow("the server stopped");
    expect(tip("main")).not.toBe(before);
    expect(fake.docs.get("1")?.mergeState).toBeUndefined();

    // After the restart the user clicks Graft again.
    dying = false;
    expect(await service.mergeFeature("1")).toEqual({ result: "already_merged" });
    expect(fake.docs.get("1")).toMatchObject({
      mergeState: "merged",
      cleanup: "offered",
      squash: { commit: tip("main"), branches: { "pi-canopy/a-000002": expect.any(String) } },
    });
    // The record is what lets Clean up delete the squashed node branch.
    expect(await service.cleanupFeature("1")).toMatchObject({
      cleanup: "done",
      deletedBranches: [FEATURE, "pi-canopy/a-000002"],
      unmergedBranches: [],
    });
  });
});

describe("feature merge (AC-M1, AC-M2)", () => {
  it("integrates Done nodes, merges into base, and cleans up keeping an unmerged branch", async () => {
    const { fake, service } = setup();
    await service.start();
    const wtA = await node("pi-canopy/a-000002", "a.txt", "a\n");
    fake.set("2", nodeDoc("pi-canopy/a-000002", wtA), { kind: "building" });
    await service.idle();
    expect(tip(FEATURE)).toBe(tip("main"));

    fake.set("2", nodeDoc("pi-canopy/a-000002", wtA), { kind: "done" });
    await service.idle();
    expect(repo.git("merge-base", "--is-ancestor", "pi-canopy/a-000002", FEATURE)).toBe("");
    expect(tip("main")).not.toBe(tip(FEATURE));

    // An unmerged node branch of the feature: Done never reached, so never integrated.
    const wtB = await node("pi-canopy/b-000003", "b.txt", "b\n");
    fake.set("3", nodeDoc("pi-canopy/b-000003", wtB), { kind: "building" });

    expect(await service.cleanupFeature("1")).toMatchObject({ kind: "refused" });
    // Merge into base waits for every live node; the user deletes the unfinished one.
    expect(await service.mergeFeature("1")).toEqual({
      kind: "refused",
      message: '1 of 2 nodes completed. Not done: "pi-canopy/b-000003".',
    });
    fake.set("3", { ...nodeDoc("pi-canopy/b-000003", wtB), deletedAt: 1 });
    expect(await service.mergeFeature("1")).toMatchObject({ result: "merged" });
    expect(fake.docs.get("1")).toMatchObject({ mergeState: "merged", cleanup: "offered" });
    expect(await service.mergeFeature("1")).toEqual({ result: "already_merged" });

    const cleaned = await service.cleanupFeature("1");
    expect(cleaned).toMatchObject({
      cleanup: "done",
      deletedBranches: [FEATURE, "pi-canopy/a-000002"],
      unmergedBranches: ["pi-canopy/b-000003"],
    });
    expect(existsSync(wtA)).toBe(false);
    expect(existsSync(wtB)).toBe(false);
    expect(branches()).toEqual(["main", "pi-canopy/b-000003"]);
    expect(fake.docs.get("1")?.cleanup).toBe("done");
    expect(await service.cleanupFeature("1")).toEqual({
      cleanup: "done",
      removedWorktrees: [],
      deletedBranches: [],
      unmergedBranches: ["pi-canopy/b-000003"],
    });
    service.stop();
  });

  it("puts a conflicting node in Needs you until I resolved it", async () => {
    const { fake, service, notices } = setup();
    await service.start();
    const wtA = await node("pi-canopy/a-000002", "shared.txt", "one\nA\nthree\n");
    const wtB = await node("pi-canopy/b-000003", "shared.txt", "one\nB\nthree\n");
    fake.set("2", nodeDoc("pi-canopy/a-000002", wtA), { kind: "done" });
    fake.set("3", nodeDoc("pi-canopy/b-000003", wtB), { kind: "done" });
    await service.idle();

    const conflict = service.integrationConflict("3");
    expect(conflict?.files).toEqual(["shared.txt"]);
    const runtime = service.wrapRuntime(() => IDLE_RUNTIME);
    expect(runtime("3").needsYou).toBe("merge_conflict");
    expect(runtime("2").needsYou).toBeNull();
    // A node whose last turn finished (`text` Needs-you mode) still shows its conflict.
    const finished = service.wrapRuntime(() => ({ ...IDLE_RUNTIME, needsYou: "turn_finished" }));
    expect(finished("3").needsYou).toBe("merge_conflict");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ threadId: "3", data: { cause: "merge_conflict" } });

    expect(await service.resolveIntegration("3")).toMatchObject({ kind: "refused" });
    await repo.write(
      join("..", "data", "worktrees", "1", "feat-oauth-integration", "shared.txt"),
      "one\nAB\nthree\n",
    );
    repo.git("-C", conflict!.path, "add", "shared.txt");
    expect(await service.resolveIntegration("3")).toHaveProperty("sha");
    expect(runtime("3").needsYou).toBeNull();
    expect(repo.git("merge-base", "--is-ancestor", "pi-canopy/b-000003", FEATURE)).toBe("");
    service.stop();
  });

  it("records a base conflict and Keep only hides the offer", async () => {
    const { fake, service } = setup();
    repo.git("switch", "--quiet", FEATURE);
    await repo.write("shared.txt", "one\nFEATURE\nthree\n");
    repo.commit("feature work");
    repo.git("switch", "--quiet", "main");
    await repo.write("shared.txt", "one\nMAIN\nthree\n");
    const mainSha = repo.commit("main work");
    fake.set("2", nodeDoc("pi-canopy/a-000002", ""), { kind: "done" });

    expect(await service.mergeFeature("1")).toEqual({ result: "conflict", files: ["shared.txt"] });
    expect(fake.docs.get("1")).toMatchObject({
      mergeState: "conflict",
      mergeConflictFiles: ["shared.txt"],
    });
    expect(tip("main")).toBe(mainSha);

    expect(await service.cleanupFeature("1", { keep: true })).toEqual({
      cleanup: "kept",
      removedWorktrees: [],
      deletedBranches: [],
      unmergedBranches: [],
    });
    expect(fake.docs.get("1")?.cleanup).toBe("kept");
    expect(branches()).toContain(FEATURE);
  });
});

describe("feature merge base", () => {
  /** One commit on the feature branch, so main lacks it. */
  async function featureWork() {
    repo.git("switch", "--quiet", FEATURE);
    await repo.write("feature.txt", "feature\n");
    repo.commit("feature work");
    repo.git("switch", "--quiet", "main");
  }

  it("merges a root from before featureBase into its Improve root's base", async () => {
    const { fake, service } = setup();
    for (const [id, doc] of Object.entries(improveDocs())) fake.set(id, doc);
    fake.set("1", legacyRootDoc());
    await featureWork();
    fake.set("2", nodeDoc("pi-canopy/a-000002", ""), { kind: "done" });

    expect(await service.mergeFeature("1")).toMatchObject({ result: "merged" });
    // U8: one squashed commit on main, holding the feature's tree.
    expect(repo.git("rev-list", "--parents", "-n", "1", "main").trim().split(" ")).toHaveLength(2);
    expect(repo.git("rev-parse", "main^{tree}")).toBe(repo.git("rev-parse", `${FEATURE}^{tree}`));
  });

  it("refuses to merge when it can't tell the base from the feature branch", async () => {
    const { fake, service } = setup();
    fake.set("1", legacyRootDoc());
    await featureWork();
    fake.set("2", nodeDoc("pi-canopy/a-000002", ""), { kind: "done" });

    expect(await service.mergeFeature("1")).toMatchObject({ kind: "refused" });
    expect(fake.docs.get("1")?.mergeState).toBeUndefined();
  });

  it("clears a merged mark whose feature branch is not in base", async () => {
    const { fake, service } = setup();
    await featureWork();
    fake.set("1", { ...rootDoc(), mergeState: "merged", cleanup: "offered" });
    await service.start();
    await service.idle();

    expect(fake.docs.get("1")?.mergeState).toBeUndefined();
    expect(fake.docs.get("1")?.cleanup).toBeUndefined();
    expect(await service.cleanupFeature("1")).toMatchObject({ kind: "refused" });
    service.stop();
  });

  it("keeps a merged mark whose feature branch is in base", async () => {
    const { fake, service } = setup();
    fake.set("1", rootDoc());
    await featureWork();
    fake.set("2", nodeDoc("pi-canopy/a-000002", ""), { kind: "done" });
    expect(await service.mergeFeature("1")).toMatchObject({ result: "merged" });

    await service.start();
    await service.idle();

    expect(fake.docs.get("1")?.mergeState).toBe("merged");
    service.stop();
  });
});

describe("a dropped node lands nothing, so it never holds the merge", () => {
  /** One commit on the feature branch, as a dropped node's commit that landed before the drop. */
  async function featureWork() {
    repo.git("switch", "--quiet", FEATURE);
    await repo.write("feature.txt", "feature\n");
    repo.commit("feature work");
    repo.git("switch", "--quiet", "main");
  }

  /** A dropped node. Its status may be outranked (archived comes first), its lifecycle is not. */
  function dropped(branch: string, status: ThreadStatus = { kind: "dropped" }) {
    return [{ ...nodeDoc(branch, ""), lifecycle: "dropped" } as ThreadDoc, status] as const;
  }

  it("merges a tree whose other nodes are Done", async () => {
    const { fake, service } = setup();
    await featureWork();
    fake.set("2", nodeDoc("pi-canopy/a-000002", ""), { kind: "done" });
    fake.set("3", ...dropped("pi-canopy/b-000003"));
    fake.set("4", ...dropped("pi-canopy/c-000004", { kind: "archived" }));

    expect(await service.mergeFeature("1")).toMatchObject({ result: "merged" });
  });

  it("names only the node that needs you, not the dropped one", async () => {
    const { fake, service } = setup();
    await featureWork();
    fake.set("2", nodeDoc("pi-canopy/a-000002", ""), {
      kind: "needs_you",
      cause: "merge_conflict",
    });
    fake.set("3", ...dropped("pi-canopy/b-000003"));
    fake.set("4", ...dropped("pi-canopy/c-000004", { kind: "archived" }));

    expect(await service.mergeFeature("1")).toEqual({
      kind: "refused",
      message: '1 node needs you. Not done: "pi-canopy/a-000002".',
    });
  });

  it("refuses a tree whose every node was dropped", async () => {
    const { fake, service } = setup();
    await featureWork();
    fake.set("2", ...dropped("pi-canopy/a-000002"));
    fake.set("3", ...dropped("pi-canopy/b-000003", { kind: "archived" }));

    expect(await service.mergeFeature("1")).toEqual({
      kind: "refused",
      message: "Every node was dropped, so the feature has nothing to merge.",
    });
    expect(fake.docs.get("1")?.mergeState).toBeUndefined();
  });
});

describe("a cleaned-up tree", () => {
  it("does not integrate its Done nodes on start: their branches were deleted", async () => {
    const warnings: unknown[] = [];
    const fake = fakeProjection();
    const service = createFeatureMerge({
      projection: fake.projection,
      dataDir: join(root, "data"),
      updateThread: (id, patch) => fake.update(id, patch),
      log: { warn: (obj: unknown) => warnings.push(obj) },
    });
    const cleaned = { ...rootDoc(), mergeState: "merged" as const, cleanup: "done" as const };
    const node2 = nodeDoc("pi-canopy/gone-000002", "");
    repo.git("branch", "-D", FEATURE);
    fake.set("1", cleaned);
    fake.set("2", node2, { kind: "done" });

    await service.start();
    await service.idle();

    expect(warnings).toEqual([]);
    expect(existsSync(join(root, "data", "worktrees", "1"))).toBe(false);
    service.stop();
  });
});

describe("conflicts with base go to the owning node (U8)", () => {
  /** main and the feature branch both change shared.txt and owned.txt. */
  async function conflicting(): Promise<string> {
    repo.git("switch", "--quiet", FEATURE);
    await repo.write("shared.txt", "one\nFEATURE\nthree\n");
    repo.commit("feature work");
    repo.git("switch", "--quiet", "main");
    await repo.write("shared.txt", "one\nMAIN\nthree\n");
    return repo.commit("main work");
  }

  function routed() {
    const wakes: WakeTarget[] = [];
    const harness = setup({
      owners: () => [
        { ownerId: "2", path: "shared.txt" },
        { ownerId: "3", path: "docs" },
      ],
      wake: async (target) => {
        wakes.push(target);
      },
    });
    harness.fake.set("1", { ...rootDoc(), lead: "head" } as ThreadDoc);
    harness.fake.set("2", nodeDoc("pi-canopy/a-000002", ""), { kind: "done" });
    return { ...harness, wakes };
  }

  it("tree done records the conflict and wakes the owner once", async () => {
    const mainSha = await conflicting();
    const { fake, service, wakes, notices } = routed();

    expect(await service.markDone("1", "OAuth shipped.")).toEqual({ ok: true });
    expect(fake.docs.get("1")).toMatchObject({
      mergeState: "conflict",
      mergeConflictFiles: ["shared.txt"],
    });
    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toMatchObject({ threadId: "2" });
    expect(wakes[0]?.text).toContain("run `git merge main`");
    expect(wakes[0]?.text).toContain("- shared.txt (yours)");
    expect(notices).toEqual([]);
    expect(tip("main")).toBe(mainSha);

    // The same conflict again (a second done mark, then the Merge click) is not routed again.
    await service.markDone("1", "OAuth shipped, again.");
    expect(await service.mergeFeature("1")).toEqual({ result: "conflict", files: ["shared.txt"] });
    expect(wakes).toHaveLength(1);
  });

  it("clears a recorded conflict once the tree merges cleanly", async () => {
    await conflicting();
    const { fake, service } = routed();
    await service.markDone("1", "OAuth shipped.");
    expect(fake.docs.get("1")?.mergeState).toBe("conflict");

    // The resolver merged main into the tree.
    repo.git("switch", "--quiet", FEATURE);
    repo.git("merge", "--quiet", "main", "-X", "ours", "-m", "merge main");
    repo.git("switch", "--quiet", "main");
    await service.markDone("1", "OAuth shipped, resolved.");
    expect(fake.docs.get("1")?.mergeState).toBeUndefined();
    expect(fake.docs.get("1")?.mergeConflictFiles).toBeUndefined();
    expect(await service.mergeFeature("1")).toMatchObject({ result: "merged" });
    expect(repo.git("log", "-1", "--format=%B", "main").trim()).toBe("OAuth shipped, resolved.");
  });

  it("stays with you when no node owns the file", async () => {
    await conflicting();
    const wakes: WakeTarget[] = [];
    const { fake, service } = setup({
      owners: () => [{ ownerId: "3", path: "docs" }],
      wake: async (target) => {
        wakes.push(target);
      },
    });
    fake.set("2", nodeDoc("pi-canopy/a-000002", ""), { kind: "done" });
    expect(await service.mergeFeature("1")).toEqual({ result: "conflict", files: ["shared.txt"] });
    expect(wakes).toEqual([]);
  });
});
