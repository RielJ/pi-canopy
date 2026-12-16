import { describe, expect, it } from "vitest";
import { manualDraftTitle } from "../fork-dialog";

describe("manualDraftTitle", () => {
  it("takes the hint's first line", () => {
    expect(manualDraftTitle("  Try React Router\nand compare bundle size", 3)).toBe(
      "Try React Router",
    );
  });

  it("shortens a long first line", () => {
    const title = manualDraftTitle("x".repeat(100), 1);
    expect(title).toHaveLength(60);
    expect(title.endsWith("…")).toBe(true);
  });

  it("falls back to Branch n without a hint", () => {
    expect(manualDraftTitle("", 1)).toBe("Branch 1");
    expect(manualDraftTitle("  \n  ", 4)).toBe("Branch 4");
  });
});
