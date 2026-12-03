import { describe, expect, it } from "vitest";
import {
  BriefAttachmentSchema,
  splitAttachedFiles,
  withAttachedFiles,
  type AttachedExcerpt,
} from "./brief-attachments";

const excerpt = (over: Partial<AttachedExcerpt> = {}): AttachedExcerpt => ({
  path: ".pi/v6.js",
  from: 1,
  to: 2,
  lines: 2,
  text: "const a = 1;\nconst b = 2;",
  ...over,
});

describe("withAttachedFiles", () => {
  it("leaves a brief with nothing attached unchanged", () => {
    expect(withAttachedFiles("Do it.", [])).toBe("Do it.");
  });

  it("appends one fenced block per file under a counted heading", () => {
    const brief = withAttachedFiles("Do it.", [
      excerpt(),
      excerpt({ path: "spec.md", from: 3, to: 4, lines: 9, text: "x\ny" }),
    ]);
    expect(brief).toContain(
      "Do it.\n\n## Attached files: 2, copied verbatim from the repository\n",
    );
    expect(brief).toContain(
      "### `.pi/v6.js`, all 2 lines\n\n```js\nconst a = 1;\nconst b = 2;\n```",
    );
    expect(brief).toContain("### `spec.md`, lines 3-4 of 9\n\n```md\nx\ny\n```");
  });

  it("fences text holding backticks with a longer fence", () => {
    const brief = withAttachedFiles("b", [excerpt({ path: "README", text: "```ts\nx\n```" })]);
    expect(brief).toContain("````\n```ts\nx\n```\n````");
  });
});

describe("splitAttachedFiles", () => {
  it("splits a brief at its attached-files section, and round-trips the count", () => {
    const brief = withAttachedFiles("Do it.", [excerpt()]);
    const split = splitAttachedFiles(brief);
    expect(split.text).toBe("Do it.\n");
    expect(split.attached?.count).toBe(1);
    expect(split.attached?.body.startsWith("The planner attached these files.")).toBe(true);
    expect(splitAttachedFiles("No files.")).toEqual({ text: "No files." });
  });
});

describe("BriefAttachmentSchema", () => {
  it("refuses a range that ends before it starts, and line 0", () => {
    expect(BriefAttachmentSchema.safeParse({ path: "a", from: 5, to: 4 }).success).toBe(false);
    expect(BriefAttachmentSchema.safeParse({ path: "a", from: 0 }).success).toBe(false);
    expect(BriefAttachmentSchema.parse({ path: " a " })).toEqual({ path: "a" });
  });
});
