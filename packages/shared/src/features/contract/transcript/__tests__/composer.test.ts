import { describe, expect, it } from "vitest";
import { formatComposerBanner } from "../composer";

describe("formatComposerBanner", () => {
  it("names the open branches, plural", () => {
    expect(
      formatComposerBanner({ kind: "waiting_on_branches", groupId: "g2", openBranches: 2 }),
    ).toBe(
      "Waiting on 2 open branches — you can still reply here anytime, or work through the branches first.",
    );
  });

  it("names one open branch, singular", () => {
    expect(
      formatComposerBanner({ kind: "waiting_on_branches", groupId: "g2", openBranches: 1 }),
    ).toBe(
      "Waiting on 1 open branch — you can still reply here anytime, or work through the branches first.",
    );
  });
});
