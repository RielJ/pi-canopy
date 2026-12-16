import { describe, expect, it } from "vitest";
import {
  DEFAULT_BUILD_CAP,
  DEFAULT_DRIVER_WAVE_CAP,
  GlobalSettingsSchema,
  ProjectSettingsSchema,
  effectiveBuildLimit,
  effectiveDefaultModel,
  isExtensionEnabled,
  isSkillEnabled,
} from "../../projects/settings";
import {
  GraphTopicSchema,
  ProjectsNeedsYouMessageSchema,
  ProjectsTopicSchema,
} from "../../sync/messages";
import { ApiErrorSchema, apiRoutes } from "../endpoints";

const requestId = "req-0001";

const project = {
  id: "p1",
  path: "/code/pi",
  name: "pi",
  baseBranch: "main",
  createdAt: 1,
  lastUsedAt: 2,
};
const projectView = {
  ...project,
  branch: "main",
  shortSha: "abc1234",
  needsYou: 1,
  pathMissing: false,
};
const settings = ProjectSettingsSchema.parse({ name: "pi", baseBranch: "main" });
const globalSettings = GlobalSettingsSchema.parse({});

describe("loop factory routes: projects, settings, status, fs (LF.1a)", () => {
  it("parses a sample of every request and response", () => {
    const r = apiRoutes;
    expect(r.listProjects.response.parse({ projects: [projectView] }).projects).toHaveLength(1);
    expect(r.addProject.body.parse({ requestId, path: "/code/pi" })).toEqual({
      requestId,
      path: "/code/pi",
    });
    expect(r.addProject.response.parse({ project: projectView }).project.id).toBe("p1");
    expect(r.updateProject.params.parse({ id: "p1" })).toEqual({ id: "p1" });
    expect(r.updateProject.body.parse({ requestId, name: "Pi" }).name).toBe("Pi");
    expect(r.updateProject.body.parse({ requestId, touch: true }).touch).toBe(true);
    expect(r.removeProject.body.parse({ requestId })).toEqual({ requestId });
    expect(r.removeProject.response.parse({ ok: true })).toEqual({ ok: true });
    expect(r.stopAllProject.body.parse({ requestId })).toEqual({ requestId });
    expect(
      r.stopAllProject.response.parse({ ok: true, aborted: ["t1"], dequeued: [] }).aborted,
    ).toEqual(["t1"]);
    expect(r.startProjectImprove.body.parse({ requestId, text: "fix it" }).text).toBe("fix it");
    expect(r.startProjectImprove.response.parse({ threadId: "t1" })).toEqual({ threadId: "t1" });
    expect(r.getProjectSettings.response.parse({ settings }).settings.driverWaveCap).toBe(5);
    expect(r.putProjectSettings.body.parse({ requestId, settings }).settings.name).toBe("pi");
    expect(r.getGlobalSettings.response.parse({ settings: globalSettings })).toEqual({
      settings: globalSettings,
    });
    expect(r.putGlobalSettings.body.parse({ requestId, settings: {} }).settings.buildCap).toBe(2);
    expect(r.getStatus.query.parse({ projectId: "p1" })).toEqual({ projectId: "p1" });
    expect(
      r.getStatus.response.parse({
        commit: "abc1234",
        env: "dev",
        running: 1,
        queued: 0,
        buildsRunning: 1,
        buildLimit: 2,
      }).env,
    ).toBe("dev");
    expect(r.browseFs.query.parse({})).toEqual({});
    expect(
      r.browseFs.response.parse({
        path: "/code",
        parent: null,
        entries: [{ name: "pi", path: "/code/pi", isGit: true }],
      }).entries,
    ).toHaveLength(1);
    expect(r.gitInit.body.parse({ requestId, path: "/code/new" }).path).toBe("/code/new");
    expect(
      r.gitInit.response.parse({ entry: { name: "new", path: "/code/new", isGit: true } }).entry,
    ).toEqual({ name: "new", path: "/code/new", isGit: true });
  });

  it("routes each endpoint to its method and path", () => {
    const r = apiRoutes;
    expect(
      [
        r.listProjects,
        r.addProject,
        r.updateProject,
        r.removeProject,
        r.stopAllProject,
        r.startProjectImprove,
        r.getProjectSettings,
        r.putProjectSettings,
        r.getGlobalSettings,
        r.putGlobalSettings,
        r.getStatus,
        r.browseFs,
        r.gitInit,
      ].map((route) => `${route.method} ${route.path}`),
    ).toEqual([
      "GET /projects",
      "POST /projects",
      "PATCH /projects/:id",
      "DELETE /projects/:id",
      "POST /projects/:id/stop-all",
      "POST /projects/:id/improve",
      "GET /projects/:id/settings",
      "PUT /projects/:id/settings",
      "GET /settings",
      "PUT /settings",
      "GET /status",
      "GET /fs/browse",
      "POST /fs/git-init",
    ]);
  });

  it("rejects relative paths and empty updates", () => {
    expect(apiRoutes.addProject.body.safeParse({ requestId, path: "code/pi" }).success).toBe(false);
    expect(apiRoutes.browseFs.query.safeParse({ path: "code" }).success).toBe(false);
    expect(apiRoutes.updateProject.body.safeParse({ requestId }).success).toBe(false);
  });

  it("drops mode from the project improve body and still needs text", () => {
    expect(
      apiRoutes.startProjectImprove.body.parse({ requestId, text: "x", mode: "build" }),
    ).not.toHaveProperty("mode");
    expect(apiRoutes.startProjectImprove.body.safeParse({ requestId, text: " " }).success).toBe(
      false,
    );
  });

  it("scopes list endpoints by an optional projectId", () => {
    expect(apiRoutes.listRoots.query.parse({ projectId: "p1" })).toEqual({ projectId: "p1" });
    expect(apiRoutes.listRoots.query.parse({})).toEqual({});
    expect(apiRoutes.listThreads.query.parse({ projectId: "p1" }).projectId).toBe("p1");
    expect(apiRoutes.graph.query.parse({ projectId: "p1" }).projectId).toBe("p1");
    expect(apiRoutes.tracker.query.parse({ projectId: "p1" }).projectId).toBe("p1");
    expect(apiRoutes.next.query.parse({ projectId: "p1" }).projectId).toBe("p1");
  });

  it("lists live threads in the project_busy error (FR-P6)", () => {
    const body = ApiErrorSchema.parse({
      error: {
        code: "project_busy",
        message: "Stop running work first",
        liveThreads: [{ id: "t1", rootId: "r1", title: "Fix", reason: "running" }],
      },
    });
    expect(body.error.liveThreads?.[0]?.reason).toBe("running");
  });
});

describe("settings defaults (FR-P8, FR-P9, FR-S2, FR-E2)", () => {
  it("defaults the global build cap to 2 and the project wave cap to 5", () => {
    expect(globalSettings.buildCap).toBe(DEFAULT_BUILD_CAP);
    expect(DEFAULT_BUILD_CAP).toBe(2);
    expect(settings.driverWaveCap).toBe(DEFAULT_DRIVER_WAVE_CAP);
    expect(DEFAULT_DRIVER_WAVE_CAP).toBe(5);
    expect(globalSettings.defaultMode).toBe("discuss");
    expect(settings.defaultMode).toBeUndefined();
  });

  it("makes a skill loadable (manual) and an extension off when no level sets it", () => {
    expect(isSkillEnabled({ name: "tdd", global: globalSettings, project: settings })).toBe(true);
    expect(isExtensionEnabled({ name: "e1", global: globalSettings, project: settings })).toBe(
      false,
    );
    expect(isSkillEnabled({ name: "tdd", global: globalSettings })).toBe(true);
  });

  it("lets the project switch override the global one", () => {
    const global = { skills: { tdd: "off" as const }, extensions: { e1: true } };
    expect(isSkillEnabled({ name: "tdd", global })).toBe(false);
    expect(isExtensionEnabled({ name: "e1", global })).toBe(true);
    const project = { skills: { tdd: "manual" as const }, extensions: { e1: false } };
    expect(isSkillEnabled({ name: "tdd", global, project })).toBe(true);
    expect(isExtensionEnabled({ name: "e1", global, project })).toBe(false);
  });

  it("caps the project build limit at the global cap", () => {
    expect(effectiveBuildLimit({ global: { buildCap: 2 }, project: {} })).toBe(2);
    expect(effectiveBuildLimit({ global: { buildCap: 4 }, project: { buildLimit: 1 } })).toBe(1);
    expect(effectiveBuildLimit({ global: { buildCap: 2 }, project: { buildLimit: 9 } })).toBe(9);
  });

  it("picks the project default model, then the global one", () => {
    const a = { provider: "anthropic", id: "a" };
    const b = { provider: "openai", id: "b" };
    expect(effectiveDefaultModel({ global: { defaultModel: a }, project: {} })).toEqual(a);
    expect(
      effectiveDefaultModel({ global: { defaultModel: a }, project: { defaultModel: b } }),
    ).toEqual(b);
    expect(effectiveDefaultModel({ global: {}, project: {} })).toBeNull();
  });

  it("rejects a zero build cap and relative browse roots", () => {
    expect(GlobalSettingsSchema.safeParse({ buildCap: 0 }).success).toBe(false);
    expect(GlobalSettingsSchema.safeParse({ browseRoots: ["code"] }).success).toBe(false);
  });
});

describe("sync: projects topic (FR-P4, FR-P5)", () => {
  it("scopes the graph topic by project", () => {
    expect(GraphTopicSchema.parse({ topic: "graph", projectId: "p1" }).projectId).toBe("p1");
    expect(GraphTopicSchema.parse({ topic: "graph" })).toEqual({ topic: "graph" });
  });

  it("carries per-project needsYou counts", () => {
    expect(ProjectsTopicSchema.parse({ topic: "projects" })).toEqual({ topic: "projects" });
    expect(
      ProjectsNeedsYouMessageSchema.parse({
        type: "projects.needsYou",
        projects: [{ projectId: "p1", needsYou: 2 }],
      }).projects,
    ).toEqual([{ projectId: "p1", needsYou: 2 }]);
    expect(
      ProjectsNeedsYouMessageSchema.safeParse({
        type: "projects.needsYou",
        projects: [{ projectId: "p1", needsYou: -1 }],
      }).success,
    ).toBe(false);
  });
});
