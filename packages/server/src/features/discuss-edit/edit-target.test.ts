import { describe, expect, it } from "vitest";
import { editTargetOf, type EditTargetDoc } from "./edit-target";

const root: EditTargetDoc = { rootId: "r", parentId: null, featureBranch: "canopy/feat-x" };

function rows(extra: Record<string, EditTargetDoc>) {
  const all: Record<string, EditTargetDoc> = { r: root, ...extra };
  return (id: string) => all[id];
}

describe("editTargetOf (tree-roles FR-DE4)", () => {
  it("edits the feature branch in place for the HEAD", () => {
    expect(editTargetOf({ threadId: "r", doc: root, lookup: rows({}) })).toEqual({
      kind: "in_place",
      branch: "canopy/feat-x",
    });
  });

  it("lands into the feature branch when no ancestor has a branch", () => {
    const a: EditTargetDoc = { rootId: "r", parentId: "r" };
    const b: EditTargetDoc = { rootId: "r", parentId: "a" };
    expect(editTargetOf({ threadId: "b", doc: b, lookup: rows({ a, b }) })).toEqual({
      kind: "branch",
      target: "canopy/feat-x",
    });
  });

  it("lands into the nearest ancestor's build or edit branch", () => {
    const build: EditTargetDoc = {
      rootId: "r",
      parentId: "r",
      build: { worktree: "/w/b", branch: "pi-canopy/b-1", startSha: "a".repeat(40) },
    };
    const edit: EditTargetDoc = {
      rootId: "r",
      parentId: "build",
      discussEdit: {
        worktree: "/w/e",
        branch: "pi-canopy/e-2",
        target: "pi-canopy/b-1",
        forkSha: "b".repeat(40),
      },
    };
    const leaf: EditTargetDoc = { rootId: "r", parentId: "edit" };
    const lookup = rows({ build, edit, leaf });
    expect(editTargetOf({ threadId: "leaf", doc: leaf, lookup })).toEqual({
      kind: "branch",
      target: "pi-canopy/e-2",
    });
    expect(editTargetOf({ threadId: "edit", doc: edit, lookup })).toEqual({
      kind: "branch",
      target: "pi-canopy/b-1",
    });
  });

  it("refuses a tree with no feature branch", () => {
    const plain: EditTargetDoc = { rootId: "p", parentId: null };
    expect(editTargetOf({ threadId: "p", doc: plain, lookup: () => undefined }).kind).toBe("none");
  });
});
