import { describe, expect, it } from "vitest";
import { hiddenRootIds, pickerRoots } from "../put-away-roots";

const open = { archived: false as const };
const roots = [
  { id: "live", tree: open },
  { id: "old", tree: { archived: true as const } },
  { id: "shipped", tree: open, feature: { mergeState: "merged" as const } },
  { id: "in-flight", tree: open, feature: { mergeState: "none" as const } },
  // Closing a tree takes its feature away, also when it was merged.
  { id: "closed", tree: open, closed: { outcome: "done" as const } },
];

describe("put-away roots", () => {
  it("keeps archived, merged and closed trees out of the picker", () => {
    expect(pickerRoots(roots)?.map((root) => root.id)).toEqual(["live", "in-flight"]);
  });

  it("hides them from All roots", () => {
    expect([...hiddenRootIds(roots, undefined)].toSorted()).toEqual(["closed", "old", "shipped"]);
  });

  it("still shows an archived tree when it is the open root", () => {
    expect([...hiddenRootIds(roots, "old")].toSorted()).toEqual(["closed", "shipped"]);
  });

  it("still shows a merged or closed tree when it is the open root", () => {
    expect([...hiddenRootIds(roots, "shipped")].toSorted()).toEqual(["closed", "old"]);
    expect([...hiddenRootIds(roots, "closed")].toSorted()).toEqual(["old", "shipped"]);
  });

  it("brings merged and closed trees back with Show finished, and nothing else", () => {
    const shown = { showMerged: true };
    expect(pickerRoots(roots, shown)?.map((root) => root.id)).toEqual([
      "live",
      "shipped",
      "in-flight",
      "closed",
    ]);
    expect([...hiddenRootIds(roots, undefined, shown)].toSorted()).toEqual(["old"]);
  });
});
