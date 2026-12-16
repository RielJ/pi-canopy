import { describe, expect, it } from "vitest";
import { hiddenRootIds, pickerRoots } from "../put-away-roots";

const open = { archived: false as const };
const roots = [
  { id: "live", tree: open },
  { id: "improve", tree: open, system: "improve" as const },
  { id: "old", tree: { archived: true as const } },
  { id: "shipped", tree: open, feature: { mergeState: "merged" as const } },
  { id: "in-flight", tree: open, feature: { mergeState: "none" as const } },
];

describe("put-away roots", () => {
  it("keeps the Improve root, archived trees and merged features out of the picker", () => {
    expect(pickerRoots(roots)?.map((root) => root.id)).toEqual(["live", "in-flight"]);
  });

  it("hides them from All roots", () => {
    expect([...hiddenRootIds(roots, undefined)].toSorted()).toEqual(["improve", "old", "shipped"]);
  });

  it("still shows an archived tree when it is the open root", () => {
    expect([...hiddenRootIds(roots, "old")].toSorted()).toEqual(["improve", "shipped"]);
  });

  it("still shows a merged feature when it is the open root", () => {
    expect([...hiddenRootIds(roots, "shipped")].toSorted()).toEqual(["improve", "old"]);
  });

  it("brings merged features back with Show merged, and nothing else", () => {
    const shown = { showMerged: true };
    expect(pickerRoots(roots, shown)?.map((root) => root.id)).toEqual([
      "live",
      "shipped",
      "in-flight",
    ]);
    expect([...hiddenRootIds(roots, undefined, shown)].toSorted()).toEqual(["improve", "old"]);
  });
});
