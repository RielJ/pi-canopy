import { describe, expect, it } from "vitest";
import { isClearApproval } from "./approval";

describe("isClearApproval (F1)", () => {
  it.each(["yes", "Yes!", "go ahead", "ok, launch it", "Looks good, proceed.", "LGTM", "approve"])(
    "approves %j",
    (text) => {
      expect(isClearApproval(text)).toBe(true);
    },
  );

  it.each([
    "no",
    "No.",
    "not yet, change X",
    "yes but change the API node",
    "don't launch",
    "don\u2019t launch",
    "wait",
    "go ahead?",
    "can you split the UI node",
    "",
  ])("does not approve %j", (text) => {
    expect(isClearApproval(text)).toBe(false);
  });
});
