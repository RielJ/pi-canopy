import { describe, expect, it } from "vitest";
import { behindText, elapsedText, isUpdateInFlight } from "../update-labels";

describe("update labels", () => {
  it("formats the elapsed time in seconds, then minutes", () => {
    expect(elapsedText(-5)).toBe("0 s");
    expect(elapsedText(42_400)).toBe("42 s");
    expect(elapsedText(120_000)).toBe("2 min");
    expect(elapsedText(185_000)).toBe("3 min 5 s");
  });

  it("counts new commits and drops an unknown count", () => {
    expect(behindText({ behind: 1, subject: "fix" })).toBe("1 new commit · fix");
    expect(behindText({ behind: 4, subject: "" })).toBe("4 new commits");
    expect(behindText({ behind: null, subject: "fix" })).toBe("fix");
  });

  it("is in flight only while building or restarting", () => {
    const base = {
      available: true,
      running: "a",
      latest: { sha: "b", subject: "", committedAt: "x" },
      behind: 1,
    } as const;
    const job = { target: "b", startedAt: "2026-11-25T04:00:00Z" };
    expect(isUpdateInFlight(undefined)).toBe(false);
    expect(isUpdateInFlight({ available: false, reason: "dev" })).toBe(false);
    expect(isUpdateInFlight({ ...base, state: "idle" })).toBe(false);
    expect(isUpdateInFlight({ ...base, state: "building", ...job })).toBe(true);
    expect(isUpdateInFlight({ ...base, state: "restarting", ...job })).toBe(true);
    expect(isUpdateInFlight({ ...base, state: "failed", ...job, error: "e" })).toBe(false);
  });
});
