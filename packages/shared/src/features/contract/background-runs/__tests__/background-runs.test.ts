import { describe, expect, it } from "vitest";
import { isRunLive, memberOfThread, memberThreadId } from "../background-runs";

describe("member thread ids", () => {
  it("round-trips ids holding the separator", () => {
    const ref = { owner: "terminal:tab/1", runId: "20261215-165701-plan", key: "A" };
    expect(memberOfThread(memberThreadId(ref))).toEqual(ref);
  });

  it("rejects other ids and malformed ones", () => {
    expect(memberOfThread("pt_123")).toBeUndefined();
    expect(memberOfThread("bgrun:a/b")).toBeUndefined();
    expect(memberOfThread("bgrun:a/%E0/c")).toBeUndefined();
    expect(memberOfThread("bgrun:a//c")).toBeUndefined();
  });
});

describe("isRunLive", () => {
  it("is true while a member runs", () => {
    expect(isRunLive({ members: [{ status: "done" }, { status: "running" }] })).toBe(true);
  });
});
