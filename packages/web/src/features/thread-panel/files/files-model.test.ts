import { describe, expect, it } from "vitest";
import { changedLines, fileTree, hunkRows, parseDiff, type FileTreeNode } from "./files-model";

const PATCH = `diff --git a/src/features/trip/a.ts b/src/features/trip/a.ts
index 1111111..2222222 100644
--- a/src/features/trip/a.ts
+++ b/src/features/trip/a.ts
@@ -1,2 +1,3 @@
 one
-two
+deux
+three
diff --git a/src/features/trip/new.ts b/src/features/trip/new.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/features/trip/new.ts
@@ -0,0 +1 @@
+hi
diff --git a/old.md b/old.md
deleted file mode 100644
index 4444444..0000000
--- a/old.md
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/x/from.ts b/x/to.ts
similarity index 90%
rename from x/from.ts
rename to x/to.ts
diff --git a/img.png b/img.png
new file mode 100644
index 0000000..5555555
Binary files /dev/null and b/img.png differ
`;

describe("parseDiff (SP-14, SP-21)", () => {
  it("reads each file's change, counts, rename source and binary flag, sorted by path", () => {
    const files = parseDiff(PATCH, undefined);
    expect(
      files.map(({ path, oldPath, change, binary, added, removed }) => ({
        path,
        oldPath,
        change,
        binary,
        added,
        removed,
      })),
    ).toEqual([
      { path: "img.png", oldPath: undefined, change: "added", binary: true, added: 0, removed: 0 },
      {
        path: "old.md",
        oldPath: undefined,
        change: "deleted",
        binary: false,
        added: 0,
        removed: 1,
      },
      {
        path: "src/features/trip/a.ts",
        oldPath: undefined,
        change: "modified",
        binary: false,
        added: 2,
        removed: 1,
      },
      {
        path: "src/features/trip/new.ts",
        oldPath: undefined,
        change: "added",
        binary: false,
        added: 1,
        removed: 0,
      },
      {
        path: "x/to.ts",
        oldPath: "x/from.ts",
        change: "renamed",
        binary: false,
        added: 0,
        removed: 0,
      },
    ]);
  });

  it("marks files outside owns, and none when the node owns nothing", () => {
    const outside = (owns: string[] | null) =>
      parseDiff(PATCH, owns)
        .filter((file) => file.outsideOwns)
        .map((file) => file.path);
    expect(outside(["src/features/trip"])).toEqual(["img.png", "old.md", "x/to.ts"]);
    expect(outside(null)).toEqual([]);
    expect(outside([])).toEqual([]);
  });

  it("is empty for an empty patch", () => {
    expect(parseDiff("", ["src"])).toEqual([]);
  });
});

function shape(nodes: readonly FileTreeNode[]): unknown[] {
  return nodes.map((node) =>
    node.kind === "folder" ? { [node.name]: shape(node.children) } : node.name,
  );
}

describe("fileTree (SP-14)", () => {
  it("lists folders first, merges single-folder chains, and sorts each level", () => {
    expect(shape(fileTree(parseDiff(PATCH, undefined)))).toEqual([
      { "src/features/trip": ["a.ts", "new.ts"] },
      { x: ["to.ts"] },
      "img.png",
      "old.md",
    ]);
  });

  it("stops merging where a folder holds files or more than one folder", () => {
    const files = parseDiff(
      [
        "diff --git a/a/b/c.ts b/a/b/c.ts\n--- a/a/b/c.ts\n+++ b/a/b/c.ts\n@@ -1 +1 @@\n-x\n+y\n",
        "diff --git a/a/d/e.ts b/a/d/e.ts\n--- a/a/d/e.ts\n+++ b/a/d/e.ts\n@@ -1 +1 @@\n-x\n+y\n",
      ].join(""),
      undefined,
    );
    expect(shape(fileTree(files))).toEqual([{ a: [{ b: ["c.ts"] }, { d: ["e.ts"] }] }]);
  });
});

describe("hunkRows", () => {
  it("numbers context, added and removed lines and drops the no-newline marker", () => {
    const [file] = parseDiff(
      [
        "diff --git a/a.ts b/a.ts",
        "--- a/a.ts",
        "+++ b/a.ts",
        "@@ -3,3 +3,3 @@",
        " keep",
        "-old",
        "+new",
        " last",
        "\\ No newline at end of file",
        "",
      ].join("\n"),
      undefined,
    );
    const hunk = file?.hunks[0];
    if (file === undefined || hunk === undefined) throw new Error("no hunk");
    expect(hunkRows(hunk)).toEqual([
      { kind: "context", oldLine: 3, newLine: 3, text: "keep" },
      { kind: "removed", oldLine: 4, text: "old" },
      { kind: "added", newLine: 4, text: "new" },
      { kind: "context", oldLine: 5, newLine: 5, text: "last" },
    ]);
    expect([...changedLines(file)]).toEqual([4]);
  });
});
