import { describe, expect, it } from "vitest";
import {
  BriefAttachmentSchema,
  splitAttachedFiles,
  withAttachedFiles,
  type AttachedRef,
} from "../brief-attachments";

const SHA = "a".repeat(64);
const excerpt = (over: Partial<AttachedRef> = {}): AttachedRef => ({
  path: ".pi/v6.js",
  from: 1,
  to: 2,
  lines: 2,
  sha: SHA,
  ...over,
});

describe("withAttachedFiles", () => {
  it("leaves a brief with nothing attached unchanged", () => {
    expect(withAttachedFiles("Do it.", [])).toBe("Do it.");
  });

  it("appends one reference line per file under a counted heading", () => {
    const brief = withAttachedFiles("Do it.", [
      excerpt(),
      excerpt({ path: "spec.md", from: 3, to: 4, lines: 9, purpose: "the\nrules" }),
    ]);
    expect(brief).toContain("Do it.\n\n## Attached files: 2, stored for recall\n");
    expect(brief).toContain(
      `- \`.pi/v6.js\`, all 2 lines. REQUIRED: recall({ "id": "${SHA}" }) before you start.`,
    );
    expect(brief).toContain(
      `- \`spec.md\`, lines 3-4 of 9: the rules. REQUIRED: recall({ "id": "${SHA}" }) before you start.`,
    );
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
    // A brief stored before attachments went by reference still splits.
    const old = "Do it.\n\n## Attached files: 3, copied verbatim from the repository\n\nbody";
    expect(splitAttachedFiles(old).attached).toEqual({ count: 3, body: "body" });
  });
});

describe("BriefAttachmentSchema", () => {
  it("refuses a range that ends before it starts, and line 0", () => {
    expect(BriefAttachmentSchema.safeParse({ path: "a", from: 5, to: 4 }).success).toBe(false);
    expect(BriefAttachmentSchema.safeParse({ path: "a", from: 0 }).success).toBe(false);
    expect(BriefAttachmentSchema.parse({ path: " a " })).toEqual({ path: "a" });
  });
});
