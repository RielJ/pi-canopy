import { describe, expect, it } from "vitest";
import { changedFilesText, readChangedFiles } from "../changed-files-text";

describe("changed files block", () => {
  it("is read back as it was written, next to other notes", () => {
    const text = changedFilesText([
      { path: "src/a b.ts" },
      { path: "src/c.ts", landedBy: { id: "t-4", label: "3A.4A", title: 'Fix "quotes" (again)' } },
    ]);
    expect(readChangedFiles(`Before.\n\n${text}\n\nAfter.`)).toEqual({
      files: [
        { path: "src/a b.ts" },
        { path: "src/c.ts", landedBy: { threadId: "t-4", title: 'Fix "quotes" (again)' } },
      ],
      rest: "Before.\n\nAfter.",
    });
  });

  it("counts the files past 20", () => {
    const files = Array.from({ length: 23 }, (_, n) => ({ path: `f${n}.ts` }));
    const text = changedFilesText(files);
    expect(text).toContain("3 more files you read changed too.");
    expect(readChangedFiles(text).files).toHaveLength(20);
  });

  it("leaves a note without the block as it is", () => {
    expect(readChangedFiles("Just a note.")).toEqual({ files: [], rest: "Just a note." });
  });
});
