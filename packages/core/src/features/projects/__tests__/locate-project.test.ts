/** Locate on a real server, with temp git repos that move and the fake harness. */
import { execFileSync } from "node:child_process";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import { RequestIdSchema } from "@pi-canopy/shared/route";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFakeStore } from "@/features/harness/fake/fake-store";
import type { ScriptedStep } from "@/features/harness/port/contract-fixture";
import { createShellRecords } from "@/features/shells/shell-records";
import { createWorktreeRecords } from "@/features/trees/worktrees/worktree-records";
import { TEST_GIT_ENV } from "@/lib/git/test-git-env";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { bootProjects, type ProjectsTestServer } from "../testing";

const sessions = createFakeStore();
let dir: string;
let repo: TempRepo;
let newPath: string;
let app: ProjectsTestServer;
let projectId: string;
let requests = 0;

const requestId = () => RequestIdSchema.parse(`req-${(requests += 1)}`);

async function repoAt(name: string): Promise<TempRepo> {
  const made = await createTempRepo(join(dir, "work", name));
  await made.write("README.md", `${name}\n`);
  made.commit("first");
  return made;
}

const add = async (path: string) => {
  const res = await app.call("POST", "/projects", { requestId: requestId(), path });
  return ProjectResponseSchema.parse(res.json).project;
};

const locate = (path: string) =>
  app.call("POST", `/projects/${projectId}/locate`, { requestId: requestId(), path });

const errorOf = ({ status, json }: { status: number; json: unknown }) => ({
  status,
  ...ApiErrorSchema.parse(json).error,
});

async function startTree(steps: readonly ScriptedStep[]) {
  app.fake.script([{ steps, usage: null }]);
  const res = await app.call("POST", "/roots", {
    requestId: requestId(),
    repoPath: repo.path,
    projectId,
    message: "Go",
  });
  const { tree } = CreateTreeResponseSchema.parse(res.json);
  const sessionId = app.trees.parts().records.getThread(tree.id)?.sessionId;
  if (sessionId == null) throw new Error("no session");
  return { treeId: tree.id, sessionId };
}

beforeEach(async () => {
  dir = await tempDir("pi-canopy-locate-");
  repo = await repoAt("app");
  newPath = join(dir, "work", "moved", "app");
  await mkdir(join(dir, "work", "moved"));
  app = await bootProjects({ dir, fake: { store: sessions } });
  projectId = (await add(repo.path)).id;
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

it("moves the project with its trees, sessions, worktrees and shells", async () => {
  const { treeId, sessionId } = await startTree([{ kind: "text", text: "done" }]);
  await vi.waitFor(async () =>
    expect(await app.fake.activity({ sessionId })).toMatchObject({ value: { kind: "idle" } }),
  );
  const worktree = join(dir, "kept-worktree");
  repo.git("worktree", "add", "--quiet", "-b", "side", worktree);
  const worktrees = createWorktreeRecords({ store: app.server.store });
  worktrees.activate({
    threadId: treeId,
    kind: "edit",
    treeId,
    path: worktree,
    repoPath: repo.path,
    branch: "side",
    baseSha: repo.git("rev-parse", "HEAD").trim(),
    at: 1,
  });
  const shells = createShellRecords({ store: app.server.store });
  const shellIn = (folder: string) =>
    shells.create({ requestId: requestId(), projectId, threadId: null, folder }).id;
  const [own, elsewhere] = [shellIn(repo.path), shellIn(`${repo.path}-other`)];
  shells.saveScreen(own, { folder: join(repo.path, "src"), screen: "$", sleptAt: 1 });

  await rename(repo.path, newPath);
  const res = await locate(newPath);

  expect(ProjectResponseSchema.parse(res.json).project).toMatchObject({
    id: projectId,
    path: newPath,
    pathMissing: false,
  });
  const { records, nodes } = app.trees.parts();
  expect(records.getTree(treeId)?.repo.path).toBe(newPath);
  expect(worktrees.get({ threadId: treeId, kind: "edit" })?.repoPath).toBe(newPath);
  expect(shells.get(own)?.folder).toBe(newPath);
  expect(shells.screen(own)?.folder).toBe(join(newPath, "src"));
  expect(shells.get(elsewhere)?.folder).toBe(`${repo.path}-other`);
  // git finds the repo from the worktree again.
  const status = execFileSync("git", ["status", "--short", "--branch"], {
    cwd: worktree,
    env: TEST_GIT_ENV,
    encoding: "utf8",
  });
  expect(status.trim()).toBe("## side");

  expect(await app.fake.isHeld({ sessionId })).toBe(false);
  expect((await nodes.sessions.ensureSession(treeId)).ok).toBe(true);
  expect(sessions.sessions.get(sessionId)?.guard.folder).toBe(newPath);
});

it("refuses while the old folder is there, and changes nothing", async () => {
  const other = await repoAt("other");
  expect(errorOf(await locate(other.path))).toMatchObject({
    status: 409,
    message: `app is still at ${repo.path}.`,
  });
  expect((await locate(repo.path)).status).toBe(200);
  expect(app.settings.settings().getProject(projectId)?.path).toBe(repo.path);
});

it("refuses another repo, a plain folder, and a folder another project has", async () => {
  await startTree([{ kind: "text", text: "done" }]);
  const other = await repoAt("other");
  await rename(repo.path, newPath);
  await vi.waitFor(async () =>
    expect(errorOf(await locate(other.path))).toMatchObject({
      status: 400,
      code: "repo_invalid",
      message: expect.stringContaining("is another repo"),
    }),
  );
  expect(errorOf(await locate(join(dir, "work", "moved")))).toMatchObject({ status: 400 });
  const taken = await add(newPath);
  expect(errorOf(await locate(newPath))).toMatchObject({
    status: 409,
    message: `${newPath} is already project ${taken.name}`,
  });
  await app.call("DELETE", `/projects/${taken.id}`, { requestId: requestId() });
  expect(errorOf(await locate(newPath)).message).toContain("which you removed");
  expect(app.settings.settings().getProject(projectId)?.path).toBe(repo.path);
});

it("refuses while a session works", async () => {
  await startTree([{ kind: "hold" }]);
  await rename(repo.path, newPath);
  await vi.waitFor(async () =>
    expect(errorOf(await locate(newPath))).toMatchObject({ status: 409, code: "project_busy" }),
  );
});
