import { describe, expect, it } from "vitest";
import { hiddenRootIds, pickerRoots } from "./put-away-roots";

const roots = [
  { id: "live" },
  { id: "improve", system: "improve" as const },
  { id: "old", archived: true as const },
];

describe("put-away roots", () => {
  it("keeps the Improve root and archived trees out of the picker", () => {
    expect(pickerRoots(roots)?.map((root) => root.id)).toEqual(["live"]);
  });

  it("hides them from All roots", () => {
    expect([...hiddenRootIds(roots, undefined)].toSorted()).toEqual(["improve", "old"]);
  });

  it("still shows an archived tree when it is the open root", () => {
    expect([...hiddenRootIds(roots, "old")]).toEqual(["improve"]);
  });
});
