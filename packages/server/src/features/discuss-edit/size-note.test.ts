import { describe, expect, it } from "vitest";
import { createSizeNotes, overLimit, sizeFromNumstat } from "./size-note";

describe("sizeFromNumstat (tree-roles FR-DE8)", () => {
  it("counts files and added plus deleted lines; a binary file counts no lines", () => {
    expect(sizeFromNumstat("10\t2\ta.ts\n0\t5\tb.ts\n-\t-\timage.png\n")).toEqual({
      files: 3,
      lines: 17,
    });
  });

  it("is zero for an empty diff", () => {
    expect(sizeFromNumstat("")).toEqual({ files: 0, lines: 0 });
  });
});

describe("overLimit", () => {
  it("passes at more than 5 files or more than 200 lines", () => {
    expect(overLimit({ files: 5, lines: 200 })).toBe(false);
    expect(overLimit({ files: 6, lines: 0 })).toBe(true);
    expect(overLimit({ files: 1, lines: 201 })).toBe(true);
  });
});

describe("createSizeNotes", () => {
  it("notes the crossing once, and again only after the edits drop under the limit", () => {
    const notes = createSizeNotes();
    const small = { files: 1, lines: 10 };
    const big = { files: 1, lines: 300 };
    expect(notes.crossed("n", small)).toBe(false);
    expect(notes.crossed("n", big)).toBe(true);
    expect(notes.crossed("n", big)).toBe(false);
    expect(notes.crossed("other", big)).toBe(true);
    expect(notes.crossed("n", small)).toBe(false);
    expect(notes.crossed("n", big)).toBe(true);
  });
});
