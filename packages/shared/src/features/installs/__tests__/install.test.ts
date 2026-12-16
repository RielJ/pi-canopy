import { describe, expect, it } from "vitest";
import { ApiErrorSchema, apiRoutes } from "../../api/endpoints";
import {
  INSTALL_OUTPUT_TAIL_MAX,
  InstallPreviewSchema,
  InstallRequestSchema,
  InstallTargetSchema,
  SearchPackagesQuerySchema,
  SearchSkillsQuerySchema,
} from "../install";

const requestId = "req-0001";

describe("install contract (skills-packages-install spec §5)", () => {
  it("refuses skill searches shorter than 2 characters (FR-1)", () => {
    expect(SearchSkillsQuerySchema.safeParse({ q: "r" }).success).toBe(false);
    expect(SearchSkillsQuerySchema.safeParse({ q: " r " }).success).toBe(false);
    expect(SearchSkillsQuerySchema.parse({ q: "react" })).toEqual({ q: "react" });
  });

  it("defaults package search to the first page of every pi-package (FR-4)", () => {
    expect(SearchPackagesQuerySchema.parse({})).toEqual({ q: "", from: 0 });
    expect(SearchPackagesQuerySchema.parse({ q: "mcp", from: "50" })).toEqual({
      q: "mcp",
      from: 50,
    });
  });

  it("requires a project id for a project target only", () => {
    expect(InstallTargetSchema.safeParse({ scope: "project" }).success).toBe(false);
    expect(InstallTargetSchema.safeParse({ scope: "project", projectId: "p1" }).success).toBe(true);
    expect(InstallTargetSchema.safeParse({ scope: "global" }).success).toBe(true);
  });

  it("defaults scripts and the global confirmation to off (FR-14, W4)", () => {
    expect(InstallRequestSchema.parse({ requestId, previewId: "pv1" })).toEqual({
      requestId,
      previewId: "pv1",
      scriptsAllowed: false,
      globalConfirmed: false,
    });
  });

  it("parses both preview kinds", () => {
    const skill = InstallPreviewSchema.parse({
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
    });
    expect(skill.kind).toBe("skill");
    const pkg = InstallPreviewSchema.parse({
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
    });
    expect(pkg.kind).toBe("package");
  });

  it("refuses an empty skill preview (FR-18)", () => {
    expect(
      InstallPreviewSchema.safeParse({
        kind: "skill",
        previewId: "pv1",
        source: "a/b",
        commit: "abc",
        target: { scope: "global" },
        items: [],
        expiresAt: 1,
      }).success,
    ).toBe(false);
  });

  it("caps the install output tail (FR-31)", () => {
    const tail = Array.from({ length: INSTALL_OUTPUT_TAIL_MAX + 1 }, (_, i) => `line ${i}`);
    const error = { code: "install_failed", message: "npm failed" };
    expect(ApiErrorSchema.safeParse({ error: { ...error, outputTail: tail } }).success).toBe(false);
    expect(
      ApiErrorSchema.safeParse({ error: { ...error, outputTail: tail.slice(1) } }).success,
    ).toBe(true);
  });

  it("registers every install route", () => {
    expect(apiRoutes.previewInstall.path).toBe("/installs/preview");
    expect(apiRoutes.uninstall.method).toBe("POST");
    expect(apiRoutes.restartServer.path).toBe("/server/restart");
  });
});
