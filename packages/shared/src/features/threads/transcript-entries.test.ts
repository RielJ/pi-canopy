import { describe, expect, it } from "vitest";
import { PULLED_SUMMARY_ENTRY_KIND, PulledSummaryEntryDataSchema } from "./index";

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
