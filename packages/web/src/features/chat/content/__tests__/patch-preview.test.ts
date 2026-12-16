import { describe, expect, it } from "vitest";
import { patchHunks, patchPreview } from "../patch-preview";

/** A patch the way pi-durable's edit tool writes it: `createTwoFilesPatch` with 4 context lines. */
function patch(...hunks: string[][]): string {
  return [
    "===================================================================",
    "--- src/app.ts",
    "+++ src/app.ts",
    ...hunks.flat(),
    "",
  ].join("\n");
}

describe("patchPreview", () => {
  it("starts one line before the first change and numbers each line", () => {
    const preview = patchPreview(
      patch(["@@ -38,7 +38,8 @@", " a", " b", " c", " d", "-old", "+new", "+added", " e"]),
    );
    expect(preview?.lines).toEqual([
      { kind: "context", number: 41, text: "d" },
      { kind: "remove", number: 42, text: "old" },
      { kind: "add", number: 42, text: "new" },
      { kind: "add", number: 43, text: "added" },
      { kind: "context", number: 44, text: "e" },
    ]);
    // a, b and c are left for the full diff.
    expect(preview?.hidden).toBe(3);
  });

  it("caps the preview and counts what it left out", () => {
    const added = Array.from({ length: 10 }, (_, i) => `+line ${i}`);
    const preview = patchPreview(patch(["@@ -1,1 +1,11 @@", " keep", ...added]), 5);
    expect(preview?.lines.map((line) => line.text)).toEqual([
      "keep",
      "line 0",
      "line 1",
      "line 2",
      "line 3",
    ]);
    expect(preview?.hidden).toBe(6);
  });

  it("stays inside the first hunk and counts later hunks as hidden", () => {
    const preview = patchPreview(
      patch(["@@ -1,2 +1,2 @@", " a", "-b", "+B"], ["@@ -90,2 +90,2 @@", " y", "-z", "+Z"]),
    );
    expect(preview?.lines.map((line) => line.number)).toEqual([1, 2, 2]);
    expect(preview?.hidden).toBe(3);
  });

  it("starts at the change when it opens the hunk", () => {
    const preview = patchPreview(patch(["@@ -0,0 +1,2 @@", "+first", "+second"]));
    expect(preview?.lines).toEqual([
      { kind: "add", number: 1, text: "first" },
      { kind: "add", number: 2, text: "second" },
    ]);
    expect(preview?.hidden).toBe(0);
  });

  it("skips the no-newline marker", () => {
    const preview = patchPreview(
      patch(["@@ -1,1 +1,1 @@", "-a", "\\ No newline at end of file", "+b"]),
    );
    expect(preview?.lines.map((line) => line.kind)).toEqual(["remove", "add"]);
  });

  it("has nothing to show for a patch with no changed lines", () => {
    expect(patchPreview(patch())).toBeUndefined();
    expect(patchPreview("not a patch")).toBeUndefined();
  });
});

describe("patchHunks", () => {
  it("numbers every line of every hunk and drops the headers", () => {
    const hunks = patchHunks(
      patch(["@@ -1,2 +1,2 @@", " a", "-b", "+B"], ["@@ -90,2 +90,2 @@", " y", "-z", "+Z"]),
    );
    expect(hunks.map((hunk) => hunk.map((line) => `${line.number}${line.text}`))).toEqual([
      ["1a", "2b", "2B"],
      ["90y", "91z", "91Z"],
    ]);
  });
});
