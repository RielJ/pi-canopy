/** `POST /roots` finds the tree's project and starts it with that project's settings. */
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { bootProjects, type ProjectsTestServer } from "../testing";

const BIG = { provider: "fake", id: "big" };
const SMALL = { provider: "fake", id: "small" };

let dir: string;
let repo: TempRepo;
let app: ProjectsTestServer;
let projectId: string;
let requests = 0;

const post = (path: string, body: Record<string, unknown>) =>
  app.call("POST", path, { requestId: `req-${(requests += 1)}`, ...body });

const createTree = (body: Record<string, unknown> = {}) =>
  post("/roots", { repoPath: repo.path, title: "Port it", ...body });

/** The tree and its head, as saved. */
async function created(body: Record<string, unknown> = {}) {
  const res = await createTree(body);
  expect(res.status).toBe(200);
  const { id } = CreateTreeResponseSchema.parse(res.json).tree;
  const { records } = app.trees.parts();
  return { tree: records.getTree(id), head: records.getThread(id) };
}

async function refused(body: Record<string, unknown>) {
  const res = await createTree(body);
  return { status: res.status, code: ApiErrorSchema.parse(res.json).error.code };
}

beforeEach(async () => {
  dir = await tempDir("pi-canopy-tree-project-");
  repo = await createTempRepo(join(dir, "work", "app"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
  app = await bootProjects({ dir });
  const added = await post("/projects", { path: repo.path });
  projectId = ProjectResponseSchema.parse(added.json).project.id;
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

it("uses the project of the folder when the request names none", async () => {
  expect((await created()).tree).toMatchObject({ projectId, repo: { path: repo.path } });
  const link = join(dir, "link");
  await symlink(repo.path, link);
  expect((await created({ repoPath: link })).tree).toMatchObject({
    projectId,
    repo: { path: repo.path },
  });
});

it("refuses a folder without a project, an unknown project and another project's folder", async () => {
  const other = await createTempRepo(join(dir, "work", "other"));
  await other.write("README.md", "two\n");
  other.commit("first");
  const invalid = { status: 400, code: "repo_invalid" };
  expect(await refused({ repoPath: other.path })).toEqual(invalid);
  expect(await refused({ repoPath: other.path, projectId })).toEqual(invalid);
  expect(await refused({ projectId: "nope" })).toEqual({ status: 404, code: "not_found" });
  app.settings.settings().updateProject({ id: projectId, patch: { removedAt: 1 } });
  expect(await refused({})).toEqual(invalid);
});

it("starts with the request's model, else the project's, else the global one", async () => {
  const settings = app.settings.settings();
  settings.putGlobalSettings({
    ...settings.globalSettings(),
    defaultModel: SMALL,
    defaultMode: "build",
  });
  const inherited = await created();
  expect(inherited.head).toMatchObject({ mode: "build", runSettings: { model: SMALL } });

  const own = settings.projectSettings(projectId);
  if (own === undefined) throw new Error("the project has no settings");
  settings.putProjectSettings({
    id: projectId,
    settings: { ...own, defaultModel: BIG, defaultMode: "discuss" },
  });
  const { head } = await created();
  expect(head).toMatchObject({ mode: "discuss", runSettings: { model: BIG } });
  if (!head?.sessionId) throw new Error("the head has no session");
  expect(app.fake.store.sessions.get(head.sessionId)?.model).toEqual(BIG);

  const named = await created({ settings: { model: SMALL } });
  expect(named.head?.runSettings.model).toEqual(SMALL);
});
