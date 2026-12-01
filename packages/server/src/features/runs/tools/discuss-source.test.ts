import { ThreadDocSchema, type ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { discussBranches, discussSource } from "./discuss-source";

const head: ThreadDoc = ThreadDocSchema.parse({
  kind: "head",
  title: "Stale threads",
  rootId: "1",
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
});
const featureRoot: ThreadDoc = { ...head, featureOf: "driver", featureBranch: "canopy/stale" };
const child: ThreadDoc = { ...head, kind: "fork", parentId: "1", title: "Archive" };

describe("discussSource", () => {
  it("reads a launched feature's branch from HEAD and its discuss descendants", () => {
    const feature = { kind: "feature", branch: "canopy/stale" };
    expect(discussSource({ thread: featureRoot, root: featureRoot })).toEqual(feature);
    expect(discussSource({ thread: child, root: featureRoot })).toEqual(feature);
  });

  it("reads a build thread's own branch, even inside a feature", () => {
    const build = {
      branch: "canopy/stale-archive",
      worktree: "/data/worktrees/2",
      startSha: "abc1234",
    };
    const builder = ThreadDocSchema.parse({ ...child, mode: "build", build });
    expect(discussSource({ thread: builder, root: featureRoot })).toEqual({
      kind: "build",
      branch: "canopy/stale-archive",
    });
  });

  it("reads a discuss child of a build node from the parent's build branch (FR-P1)", () => {
    // The child auto-starts when the build is Done, possibly before the build is merged into the
    // feature branch, so it reads the build branch, then the feature branch once that is gone.
    const build = {
      branch: "canopy/stale-api",
      worktree: "/data/worktrees/2",
      startSha: "abc1234",
    };
    const builder = ThreadDocSchema.parse({ ...child, mode: "build", build });
    const waiter: ThreadDoc = { ...child, parentId: "2", title: "Decide" };
    expect(discussSource({ thread: waiter, root: featureRoot, parent: builder })).toEqual({
      kind: "parent_build",
      branch: "canopy/stale-api",
      fallback: { kind: "feature", branch: "canopy/stale" },
    });
    expect(
      discussBranches(discussSource({ thread: waiter, root: featureRoot, parent: builder })),
    ).toEqual({ branches: ["canopy/stale-api", "canopy/stale"], baseCommitFallback: true });
    expect(discussBranches({ kind: "build", branch: "b" })).toEqual({
      branches: ["b"],
      baseCommitFallback: false,
    });
    expect(discussBranches({ kind: "base", branch: undefined })).toEqual({
      branches: [],
      baseCommitFallback: true,
    });
    // A discuss parent changes nothing.
    expect(discussSource({ thread: waiter, root: featureRoot, parent: child })).toEqual({
      kind: "feature",
      branch: "canopy/stale",
    });
  });

  it("reads the base branch when the tree was never launched as a feature", () => {
    const withRepo = { ...head, repo: { path: "/repo", baseBranch: "main", baseSha: "abc123" } };
    expect(discussSource({ thread: child, root: withRepo })).toEqual({
      kind: "base",
      branch: "main",
    });
    // No repo to read a branch from: the resolver falls back to the base commit.
    expect(discussSource({ thread: head, root: head })).toEqual({
      kind: "base",
      branch: undefined,
    });
    expect(discussSource({ thread: child, root: undefined })).toEqual({
      kind: "base",
      branch: undefined,
    });
  });
});
