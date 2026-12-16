import { describe, expect, it } from "vitest";
import { InstallPreviewSchema } from "../install";
import { installRoutes } from "../install-routes";

const skillPreview = {
  harness: "pi",
  kind: "skill",
  previewId: "pv1",
  source: "mattpocock/skills",
  commit: "abc1234",
  target: { scope: "project", projectId: "p1" },
  items: [
    {
      name: "grill-me",
      description: "Grill the user",
      skillMd: "# Grill",
      files: ["SKILL.md"],
      targetPath: "/code/pi/.pi/skills/grill-me",
      clash: "none",
    },
  ],
  expiresAt: 1,
};

const packagePreview = {
  harness: "pi",
  kind: "package",
  previewId: "pv2",
  source: "npm:pi-foo@1.2.3",
  name: "pi-foo",
  version: "1.2.3",
  description: "",
  weeklyDownloads: null,
  repositoryUrl: null,
  manifest: null,
  dependencies: {},
  scripts: [{ name: "postinstall", command: "node x.js", lifecycle: true }],
  provides: { extensions: 1, skills: 0, prompts: 2, themes: 0 },
  target: { scope: "global" },
  targetPath: "/home/u/.pi/agent/settings.json",
  expiresAt: 1,
};

describe("InstallPreviewSchema", () => {
  it("parses a skill and a package preview of the pi harness", () => {
    const skill = InstallPreviewSchema.parse(skillPreview);
    const pkg = InstallPreviewSchema.parse(packagePreview);
    expect([skill.harness, skill.kind]).toEqual(["pi", "skill"]);
    expect([pkg.harness, pkg.kind]).toEqual(["pi", "package"]);
  });

  it("keeps the package fields the preview dialog shows", () => {
    const pkg = InstallPreviewSchema.parse({ ...packagePreview, manifest: { extensions: ["x"] } });
    expect(pkg).toMatchObject({
      manifest: { extensions: ["x"] },
      provides: { extensions: 1, skills: 0, prompts: 2, themes: 0 },
    });
  });

  it("rejects a preview with no harness or another one", () => {
    const { harness: _harness, ...bare } = skillPreview;
    expect(InstallPreviewSchema.safeParse(bare).success).toBe(false);
    expect(InstallPreviewSchema.safeParse({ ...skillPreview, harness: "other" }).success).toBe(
      false,
    );
  });

  it("refuses an empty skill preview", () => {
    expect(InstallPreviewSchema.safeParse({ ...skillPreview, items: [] }).success).toBe(false);
  });

  it("is what previewInstall answers", () => {
    expect(installRoutes.previewInstall.response).toBe(InstallPreviewSchema);
  });
});
