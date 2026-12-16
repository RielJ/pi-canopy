import { describe, expect, it } from "vitest";
import { featureBranchName } from "../../feature-roots/feature-root";
import { apiRoutes } from "../endpoints";

const requestId = "req-0001";

describe("loop factory routes: skills, extensions, feature roots (LF.1b)", () => {
  it("routes each endpoint to its method and path", () => {
    const r = apiRoutes;
    expect(
      [
        r.listSkills,
        r.listExtensions,
        r.confirmFeatureComplete,
        r.mergeFeature,
        r.cleanupFeature,
      ].map((route) => `${route.method} ${route.path}`),
    ).toEqual([
      "GET /projects/:id/skills",
      "GET /projects/:id/extensions",
      "POST /threads/:id/feature-complete",
      "POST /roots/:id/merge-feature",
      "POST /roots/:id/cleanup",
    ]);
  });

  it("parses skill and extension views", () => {
    const skill = {
      name: "tdd",
      description: "Test first",
      path: "/home/u/.pi/agent/skills/tdd/SKILL.md",
      scope: "global",
      mode: "auto",
      missing: false,
      installedBy: "local",
    };
    expect(
      apiRoutes.listSkills.response.parse({
        skills: [skill],
        duplicates: [
          {
            name: "tdd",
            path: "/home/u/.agents/skills/tdd/SKILL.md",
            scope: "global",
            keptPath: skill.path,
          },
        ],
      }).skills,
    ).toEqual([skill]);
    expect(
      apiRoutes.listSkills.response.safeParse({
        skills: [{ ...skill, scope: "repo" }],
        duplicates: [],
      }).success,
    ).toBe(false);
    expect(
      apiRoutes.readSkillFile.params.safeParse({ id: "p1", scope: "project", name: "tdd" }).success,
    ).toBe(true);
    expect(
      apiRoutes.readSkillFile.params.safeParse({ id: "p1", scope: "repo", name: "tdd" }).success,
    ).toBe(false);
    const extension = {
      id: "guard",
      path: "/home/u/.pi/agent/extensions/guard.ts",
      source: "global",
      scope: "global",
      installedBy: "local",
      enabled: false,
      level: "partial",
      skipped: ["registerCommand"],
    };
    expect(apiRoutes.listExtensions.response.parse({ extensions: [extension] }).extensions).toEqual(
      [extension],
    );
    expect(
      apiRoutes.listExtensions.response.safeParse({ extensions: [{ ...extension, level: "ok" }] })
        .success,
    ).toBe(false);
  });

  it("parses feature-root requests and results", () => {
    expect(apiRoutes.confirmFeatureComplete.body.parse({ requestId })).toEqual({ requestId });
    expect(apiRoutes.mergeFeature.body.parse({ requestId })).toEqual({ requestId });
    expect(apiRoutes.mergeFeature.response.parse({ result: "merged", sha: "abc" })).toEqual({
      result: "merged",
      sha: "abc",
    });
    expect(apiRoutes.mergeFeature.response.parse({ result: "already_merged" })).toEqual({
      result: "already_merged",
    });
    expect(
      apiRoutes.mergeFeature.response.safeParse({ result: "conflict", files: [] }).success,
    ).toBe(false);
    expect(apiRoutes.cleanupFeature.body.parse({ requestId, keep: true }).keep).toBe(true);
    expect(
      apiRoutes.cleanupFeature.response.parse({
        cleanup: "done",
        removedWorktrees: ["/w/a"],
        deletedBranches: ["canopy/feat-x"],
        unmergedBranches: [],
      }).cleanup,
    ).toBe("done");
    expect(featureBranchName("login")).toBe("canopy/feat-login");
  });
});
