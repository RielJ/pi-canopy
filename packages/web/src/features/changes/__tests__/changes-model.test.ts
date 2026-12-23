import type { DiffHunk, FileChange } from "@pi-canopy/shared/changes/changes";
import { describe, expect, it } from "vitest";
import {
  filesByFolder,
  hunkHeader,
  numberedLines,
  recordingNote,
  scopeOfValue,
  scopeValue,
  splitRows,
  stepNode,
} from "../changes-model";

/** A hunk from lines written as in a patch: ` same`, `-old`, `+new`. */
function hunk(oldStart: number, newStart: number, lines: readonly string[]): DiffHunk {
  const kinds = { " ": "context", "-": "remove", "+": "add" } as const;
  return {
    turn: 1,
    commit: null,
    oldStart,
    newStart,
    lines: lines.map((line) => {
      const sign = line[0];
      if (sign !== " " && sign !== "-" && sign !== "+") throw new Error(`no sign: ${line}`);
      return { kind: kinds[sign], text: line.slice(1) };
    }),
  };
}

/** Each side-by-side row as `<old number><text>|<new number><text>`. */
function shown(value: DiffHunk): string[] {
  return splitRows(numberedLines(value)).map(({ old, new: next }) =>
    [
      old === null ? "" : `${old.oldLine}${old.text}`,
      next === null ? "" : `${next.newLine}${next.text}`,
    ].join("|"),
  );
}

describe("splitRows", () => {
  it("puts replaced lines side by side and numbers each side from its own start", () => {
    const value = hunk(24, 26, [" a", "-b", "+c", "+d", " e"]);
    expect(shown(value)).toEqual(["24a|26a", "25b|27c", "|28d", "26e|29e"]);
    expect(hunkHeader(value)).toBe("@@ -24,3 +26,4 @@");
  });

  it("does not pair a removal with the additions before it", () => {
    expect(shown(hunk(1, 1, ["+a", "-b"]))).toEqual(["|1a", "1b|"]);
  });
});

describe("filesByFolder", () => {
  it("groups by folder in path order, with top-level files first", () => {
    const file = (path: string): FileChange => ({ path, change: "modified", hunks: [] });
    const groups = filesByFolder([file("src/b.ts"), file("readme.md"), file("src/a.ts")]);
    expect(groups.map(({ folder, files }) => [folder, ...files.map(({ path }) => path)])).toEqual([
      ["", "readme.md"],
      ["src", "src/a.ts", "src/b.ts"],
    ]);
  });
});

describe("recordingNote", () => {
  const turns = [
    { turn: 1, recorded: "full" },
    { turn: 2, recorded: "partly" },
    { turn: 3, recorded: "not" },
    { turn: 4, recorded: "not" },
  ] as const;

  it("names the incomplete turns that are shown", () => {
    expect(recordingNote({ turns, narrowedTo: undefined })).toBe(
      "Turn 2 was recorded late, so its first edits may be missing. Turns 3, 4 were not recorded, so files show only as they ended.",
    );
    expect(recordingNote({ turns, narrowedTo: 1 })).toBeUndefined();
  });
});

describe("the scope", () => {
  it("survives the select", () => {
    for (const scope of [{}, { turn: 2 }, { commit: "12e4567" }]) {
      expect(scopeOfValue(scopeValue(scope))).toEqual(scope);
    }
  });
});

describe("stepNode", () => {
  it("goes through all nodes and each node, and around at the ends", () => {
    const ids = ["a", "b"];
    expect(stepNode({ ids, current: undefined, step: 1 })).toBe("a");
    expect(stepNode({ ids, current: "b", step: 1 })).toBeUndefined();
    expect(stepNode({ ids, current: undefined, step: -1 })).toBe("b");
  });
});
