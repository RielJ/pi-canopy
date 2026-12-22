/**
 * `GET /status` (loop factory FR-Q3, FR-U1) on a real server with the fake harness. Core has no
 * build queue yet, so the build counts are 0.
 */
import { join } from "node:path";
import {
  ProjectResponseSchema,
  StatusViewSchema,
} from "@pi-canopy/shared/projects/project-requests";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootProjects, type ProjectsTestServer } from "@/features/projects/testing";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { createStatusFeature } from "../feature";

let dir: string;
let repo: TempRepo;
let app: ProjectsTestServer;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-status-route-");
  repo = await createTempRepo(join(dir, "work", "app"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  app = await bootProjects({
    dir,
    more: ({ settings, trees, registry }) => [
      createStatusFeature({
        settings,
        trees,
        registry,
        build: async () => ({ commit: "abc1234", env: "dev" }),
      }),
    ],
  });
  const settings = app.settings.settings();
  settings.putGlobalSettings({
    ...settings.globalSettings(),
    browseRoots: [join(dir, "work")],
    buildCap: 3,
    defaultModel: { provider: "fake", id: "global-model" },
  });
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

const status = async (query = "") => {
  const res = await app.call("GET", `/status${query}`);
  expect(res.status).toBe(200);
  return StatusViewSchema.parse(res.json);
};

describe("GET /status", () => {
  it("without a project: build, zero counts and the global model, no buildLimit", async () => {
    expect(await status()).toEqual({
      commit: "abc1234",
      env: "dev",
      running: 0,
      queued: 0,
      buildsRunning: 0,
      model: { provider: "fake", id: "global-model" },
    });
  });

  it("with a project: its build limit over the global cap, its model over the global one, and its running threads", async () => {
    const added = await app.call("POST", "/projects", { requestId: "p-1", path: repo.path });
    const projectId = ProjectResponseSchema.parse(added.json).project.id;
    expect((await status(`?projectId=${projectId}`)).buildLimit).toBe(3);

    const store = app.settings.settings();
    const current = store.projectSettings(projectId);
    if (current === undefined) throw new Error("project settings missing");
    store.putProjectSettings({
      id: projectId,
      settings: {
        ...current,
        buildLimit: 1,
        defaultModel: { provider: "fake", id: "project-model" },
      },
    });
    app.fake.script([{ steps: [{ kind: "hold" }], usage: null }]);
    const created = await app.call("POST", "/roots", {
      requestId: "r-1",
      repoPath: repo.path,
      projectId,
      message: "Go",
    });
    CreateTreeResponseSchema.parse(created.json);

    await vi.waitFor(async () => {
      expect(await status(`?projectId=${projectId}`)).toMatchObject({
        running: 1,
        buildLimit: 1,
        model: { provider: "fake", id: "project-model" },
      });
    });
    expect((await status()).running).toBe(1);
  });

  it("an unknown projectId has no project level", async () => {
    const view = await status("?projectId=nope");
    expect(view).toMatchObject({ running: 0, buildLimit: 3, model: { id: "global-model" } });
  });
});
