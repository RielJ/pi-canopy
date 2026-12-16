import { describe, expect, it } from "vitest";
import { TAG_PALETTE, tagColor } from "../tag-color";

describe("tagColor (SP-15)", () => {
  it("gives the same name the same color every time", () => {
    expect(tagColor("sync")).toBe(tagColor("sync"));
    expect(tagColor("e2e")).toBe(tagColor(`e${"2"}e`));
  });

  it("always picks from the palette and spreads names over it", () => {
    const names = ["sync", "auth", "ui", "e2e", "mobile", "perf", "graph", "chat", "docs", "api"];
    const colors = new Set(names.map(tagColor));
    for (const color of colors) expect(TAG_PALETTE).toContain(color);
    expect(colors.size).toBeGreaterThan(3);
  });
});
