import { describe, expect, it } from "vitest";
import {
  CanopyNoticeDataSchema,
  MODE_CHANGE_ENTRY_KIND,
  ModeChangeEntryDataSchema,
  PULLED_SUMMARY_ENTRY_KIND,
  PulledSummaryEntryDataSchema,
} from "../transcript-entries";

describe("canopy.notice causes (FR-S7, FR-E10)", () => {
  it("parses skill_missing and extension_failed with their text", () => {
    const skill = { cause: "skill_missing", text: "Skill tdd is missing.", skills: ["tdd"] };
    expect(CanopyNoticeDataSchema.parse(skill)).toEqual(skill);
    const ext = { cause: "extension_failed", text: "Extension e1 failed.", extensionId: "e1" };
    expect(CanopyNoticeDataSchema.parse(ext)).toEqual(ext);
  });

  it("rejects a skill_missing with no skills or an extension_failed with no id", () => {
    expect(
      CanopyNoticeDataSchema.safeParse({ cause: "skill_missing", text: "x", skills: [] }).success,
    ).toBe(false);
    expect(
      CanopyNoticeDataSchema.safeParse({ cause: "extension_failed", text: "x", extensionId: "" })
        .success,
    ).toBe(false);
    expect(
      CanopyNoticeDataSchema.safeParse({ cause: "skill_missing", skills: ["a"] }).success,
    ).toBe(false);
  });
});

describe("canopy.pulled_summary (W10.2)", () => {
  it("names the entry kind", () => {
    expect(PULLED_SUMMARY_ENTRY_KIND).toBe("canopy.pulled_summary");
  });

  it("carries the source thread, its title and its summary", () => {
    const data = { fromThreadId: "t2", title: "Router", summary: "Use TanStack Router." };
    expect(PulledSummaryEntryDataSchema.parse(data)).toEqual(data);
  });

  it.each([
    ["no source thread", { title: "Router", summary: "s" }],
    ["an empty source thread", { fromThreadId: "", title: "Router", summary: "s" }],
    ["no summary", { fromThreadId: "t2", title: "Router" }],
  ])("rejects %s", (_name, input) => {
    expect(PulledSummaryEntryDataSchema.safeParse(input).success).toBe(false);
  });
});

describe("canopy.mode_change (FR-4)", () => {
  it("names the entry kind and carries both modes", () => {
    expect(MODE_CHANGE_ENTRY_KIND).toBe("canopy.mode_change");
    expect(ModeChangeEntryDataSchema.parse({ from: "discuss", to: "build" })).toEqual({
      from: "discuss",
      to: "build",
    });
    expect(ModeChangeEntryDataSchema.safeParse({ from: "discuss", to: "plan" }).success).toBe(
      false,
    );
  });
});
