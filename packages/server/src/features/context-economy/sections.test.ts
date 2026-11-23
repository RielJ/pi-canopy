import { describe, expect, it } from "vitest";
import {
  buildSections,
  CAVEMAN_MODES,
  CAVEMAN_SECTION_KEY,
  cavemanText,
  EXPLAINER_SECTION_KEY,
  EXPLAINER_TEXT,
  sectionTexts,
} from "./sections";

// Rendering through Durable is covered by context-economy.test.ts, which compares the system
// prompts of two real requests.
describe("context-economy sections", () => {
  it.each(CAVEMAN_MODES)("are byte-identical across two builds (mode %s)", (mode) => {
    const encode = (texts: ReturnType<typeof sectionTexts>) => Buffer.from(JSON.stringify(texts));
    expect(encode(sectionTexts(mode)).equals(encode(sectionTexts(mode)))).toBe(true);
    expect(buildSections(mode).map((s) => s.key)).toEqual(sectionTexts(mode).map((s) => s.key));
  });

  it("puts caveman first and the explainer last, and drops caveman when off", () => {
    expect(sectionTexts("full").map((s) => s.key)).toEqual([
      CAVEMAN_SECTION_KEY,
      EXPLAINER_SECTION_KEY,
    ]);
    expect(sectionTexts("off")).toEqual([{ key: EXPLAINER_SECTION_KEY, text: EXPLAINER_TEXT }]);
  });

  it("keeps only the active mode's intensity row and examples", () => {
    const ultra = cavemanText("ultra");
    expect(ultra.startsWith("CAVEMAN MODE ACTIVE — level: ultra\n\n")).toBe(true);
    expect(ultra).toContain("| **ultra** |");
    expect(ultra).not.toContain("| **lite** |");
    expect(ultra).not.toContain("- lite: ");
    expect(cavemanText("wenyan")).toContain("level: wenyan-full");
  });

  it("names the recall tool, not cm_recall", () => {
    expect(EXPLAINER_TEXT).toContain("`recall`");
    expect(EXPLAINER_TEXT).not.toContain("cm_recall");
  });
});
