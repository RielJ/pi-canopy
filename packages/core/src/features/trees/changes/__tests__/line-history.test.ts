import type { DiffHunk } from "@pi-canopy/shared/changes/changes";
import { describe, expect, it } from "vitest";
import { createLineHistory, linesOf } from "../line-history";

const SIGN = { context: " ", add: "+", remove: "-" };

/** `@@ -old +new @@ turn commit`, then the lines as in a patch, `!N` when turn N changed one. */
const print = (hunks: readonly DiffHunk[]): string[] =>
  hunks.flatMap(({ oldStart, newStart, turn, commit, lines }) => [
    `@@ -${oldStart} +${newStart} @@ ${turn} ${commit ?? "uncommitted"}`,
    ...lines.map(
      ({ kind, text, changedInTurn }) =>
        `${SIGN[kind]}${text}${changedInTurn === undefined ? "" : ` !${changedInTurn}`}`,
    ),
  ]);

const letters = (text: string): string[] => text.split("");

describe("linesOf", () => {
  it.each([
    ["", []],
    ["a", ["a"]],
    ["a\n", ["a"]],
    ["a\n\n", ["a", ""]],
  ])("splits %j", (text, lines) => expect(linesOf(text)).toEqual(lines));
});

describe("line history", () => {
  it("shows each line under the turn that changed it, and drops what a later turn undid", () => {
    const file = createLineHistory(letters("abc"));
    file.step(1, letters("aXYc"));
    file.step(2, letters("aXZc"));
    expect(print(file.allTurns())).toEqual([
      "@@ -1 +1 @@ 1 uncommitted",
      " a",
      "-b",
      "+X",
      "@@ -3 +3 @@ 2 uncommitted",
      "+Z",
      " c",
    ]);
  });

  it("marks the lines of one turn that a later turn changed", () => {
    const file = createLineHistory(letters("abc"));
    file.step(1, letters("aXYc"));
    file.step(2, letters("XZc"));
    expect(print(file.oneTurn(1))).toEqual([
      "@@ -1 +1 @@ 1 uncommitted",
      " a !2",
      "-b",
      "+X",
      "+Y !2",
      " c",
    ]);
    expect(print(file.oneTurn(2))).toEqual([
      "@@ -1 +1 @@ 2 uncommitted",
      "-a",
      " X",
      "-Y",
      "+Z",
      " c",
    ]);
    expect(file.oneTurn(3)).toEqual([]);
  });

  it("does not count what changed between the turns as the node's", () => {
    const file = createLineHistory(letters("abc"));
    file.step(1, letters("abXc"));
    file.step(null, letters("bXcO"));
    file.step(3, letters("bXcOY"));
    expect(print(file.allTurns())).toEqual([
      "@@ -1 +1 @@ 1 uncommitted",
      " b",
      "+X",
      " c",
      " O",
      "@@ -3 +5 @@ 3 uncommitted",
      "+Y",
    ]);
    expect(print(file.oneTurn(1))).toEqual(["@@ -1 +1 @@ 1 uncommitted", " a", " b", "+X", " c"]);
  });

  it("names the commit a change is in, also one made in a later turn", () => {
    const file = createLineHistory(letters("a"));
    file.step(1, letters("aX"));
    file.step(2, letters("aXY"));
    file.committed("c0ffee1");
    file.step(3, letters("aXYZ"));
    expect(print(file.allTurns())).toEqual([
      "@@ -1 +1 @@ 1 c0ffee1",
      " a",
      "+X",
      "@@ -1 +3 @@ 2 c0ffee1",
      "+Y",
      "@@ -1 +4 @@ 3 uncommitted",
      "+Z",
    ]);
  });

  it("starts a hunk where git does, three lines before the change", () => {
    const before = letters("abcdefghijklmnopqrstuvwxyz");
    const file = createLineHistory(before);
    file.step(1, letters("abcdeFghijklmnopqrstuVwxyz"));
    const [first, second, ...rest] = file.allTurns();
    expect(rest).toEqual([]);
    expect(first).toMatchObject({ oldStart: 3, newStart: 3 });
    expect(first?.lines).toHaveLength(8);
    expect(second).toMatchObject({ oldStart: 19, newStart: 19 });
    // Changes six lines apart or less share a hunk.
    const near = createLineHistory(before);
    near.step(1, letters("abcdeFghijkLmnopqrstuvwxyz"));
    expect(near.allTurns()).toHaveLength(1);
  });

  it("shows a new, an emptied and an untouched file", () => {
    const added = createLineHistory([]);
    added.step(1, letters("ab"));
    expect(print(added.allTurns())).toEqual(["@@ -0 +1 @@ 1 uncommitted", "+a", "+b"]);
    const emptied = createLineHistory(letters("ab"));
    emptied.step(1, []);
    expect(print(emptied.allTurns())).toEqual(["@@ -1 +0 @@ 1 uncommitted", "-a", "-b"]);
    const undone = createLineHistory(letters("ab"));
    undone.step(1, letters("aXb"));
    undone.step(2, letters("ab"));
    expect(undone.allTurns()).toEqual([]);
  });

  it("shows a file as rewritten when a diff would take too long", () => {
    const file = createLineHistory(Array.from({ length: 5_000 }, (_, at) => `old ${at}`));
    file.step(
      1,
      Array.from({ length: 5_000 }, (_, at) => `new ${at}`),
    );
    const [hunk] = file.allTurns();
    expect(hunk?.lines).toHaveLength(10_000);
  });
});
