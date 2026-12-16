import { describe, expect, it } from "vitest";
import { modelFailureText } from "../model-failure";

describe("modelFailureText", () => {
  it("turns pi-ai's missing-credentials error into the login command for that provider", () => {
    expect(modelFailureText("Provider is not configured: anthropic")).toBe(
      "pi is not logged in to anthropic. Run `pi auth login anthropic` on the machine running " +
        "pi-canopy, then retry.",
    );
  });

  it("keeps any other error after the generic sentence", () => {
    expect(modelFailureText("429 rate limited")).toBe("The model request failed. 429 rate limited");
  });

  it("says only the generic sentence without an error message", () => {
    expect(modelFailureText(undefined)).toBe("The model request failed.");
    expect(modelFailureText("  ")).toBe("The model request failed.");
  });
});
