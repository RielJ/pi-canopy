import { describe, expect, it } from "vitest";
import { defaultRunSettingsView, RunSettingsViewSchema } from "../run-settings";

describe("defaultRunSettingsView", () => {
  it("is a valid view with no model, the text needs-you mode and a queued build", () => {
    const view = defaultRunSettingsView();
    expect(RunSettingsViewSchema.parse(view)).toEqual(view);
    expect(view).toMatchObject({ model: null, needsYouMode: "text", buildExecution: "queued" });
  });

  it("returns a new object each call", () => {
    expect(defaultRunSettingsView()).not.toBe(defaultRunSettingsView());
  });
});
