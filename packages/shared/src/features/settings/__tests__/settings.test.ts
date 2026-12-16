import { describe, expect, it } from "vitest";
import { modelRoutes } from "../model-routes";
import { ListHarnessesResponseSchema } from "../harness-settings";
import { SetDenyListRequestSchema } from "../pi-panel";
import { GlobalSettingsViewSchema, ProjectSettingsViewSchema } from "../project-settings";

const piSettings = { harness: "pi", name: "app", baseBranch: "main" };

describe("ProjectSettingsViewSchema", () => {
  it("parses the pi variant and defaults skills and extensions", () => {
    const view = ProjectSettingsViewSchema.parse(piSettings);
    expect(view).toMatchObject({ harness: "pi", skills: {}, extensions: {}, runCommands: [] });
  });

  it("rejects a harness with no variant", () => {
    expect(ProjectSettingsViewSchema.safeParse({ ...piSettings, harness: "other" }).success).toBe(
      false,
    );
  });

  it("rejects a skill mode that is not off, manual or auto", () => {
    expect(
      ProjectSettingsViewSchema.safeParse({ ...piSettings, skills: { review: "sometimes" } })
        .success,
    ).toBe(false);
  });
});

describe("GlobalSettingsViewSchema", () => {
  it("fills the defaults, skills and extensions included, from the pi variant alone", () => {
    expect(GlobalSettingsViewSchema.parse({ harness: "pi" })).toEqual({
      harness: "pi",
      buildCap: 2,
      defaultMode: "discuss",
      skills: {},
      extensions: {},
    });
  });

  it("keeps skills and extensions in the pi variant, and rejects a settings object with none", () => {
    const view = GlobalSettingsViewSchema.parse({
      harness: "pi",
      skills: { review: "auto" },
      extensions: { ext: true },
    });
    expect(view).toMatchObject({ skills: { review: "auto" }, extensions: { ext: true } });
    expect(GlobalSettingsViewSchema.safeParse({}).success).toBe(false);
    expect(GlobalSettingsViewSchema.safeParse({ harness: "other" }).success).toBe(false);
  });

  it("rejects a skill mode that is not off, manual or auto", () => {
    expect(
      GlobalSettingsViewSchema.safeParse({ harness: "pi", skills: { review: "sometimes" } })
        .success,
    ).toBe(false);
  });

  it("rejects a relative browse root", () => {
    expect(
      GlobalSettingsViewSchema.safeParse({ harness: "pi", browseRoots: ["src"] }).success,
    ).toBe(false);
  });
});

describe("setDenyList", () => {
  const entry = { extension: "ext", reason: "slow", origin: "user" };

  it("is the pi harness's route and answers with the harness list", () => {
    expect(modelRoutes.setDenyList.path).toBe("/harnesses/pi/deny-list");
    expect(modelRoutes.setDenyList.response).toBe(ListHarnessesResponseSchema);
  });

  it("accepts a list and rejects one that names an extension twice", () => {
    const base = { requestId: "r1", hostClass: "tree" };
    expect(SetDenyListRequestSchema.safeParse({ ...base, entries: [entry] }).success).toBe(true);
    expect(SetDenyListRequestSchema.safeParse({ ...base, entries: [entry, entry] }).success).toBe(
      false,
    );
  });
});
