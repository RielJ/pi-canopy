/**
 * The project routes on a real server with a temp `canopy.sqlite`, temp git repos and the fake
 * harness. The browse root is always a temp folder, so no test reads the real home folder.
 */
import { mkdir, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import {
  BrowseFsResponseSchema,
  GitInitResponseSchema,
  ListBranchesResponseSchema,
  SearchFsResponseSchema,
  ListProjectsResponseSchema,
  ProjectResponseSchema,
  RecentReposResponseSchema,
  StopAllProjectResponseSchema,
} from "@pi-canopy/shared/projects/project-requests";
import { FolderFactsSchema } from "@pi-canopy/shared/projects/project";
import { ProjectsNeedsYouMessageSchema } from "@pi-canopy/shared/sync/sync";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeHarnessOptions } from "@/features/harness/fake/fake-harness";
import type { ScriptedStep } from "@/features/harness/port/contract-fixture";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { bootProjects, type ProjectsTestServer } from "../testing";

let dir: string;
let work: string;
let repo: TempRepo;
let app: ProjectsTestServer;
let requests = 0;

const requestId = (): string => `req-${(requests += 1)}`;

async function boot(fake: FakeHarnessOptions = {}): Promise<void> {
  app = await bootProjects({ dir, fake });
  const settings = app.settings.settings();
  settings.putGlobalSettings({ ...settings.globalSettings(), browseRoots: [work] });
}

const add = (path: string, more: Record<string, unknown> = {}) =>
  app.call("POST", "/projects", { requestId: requestId(), path, ...more });

async function added(path: string, more: Record<string, unknown> = {}) {
  const res = await add(path, more);
  expect(res.status).toBe(200);
  return ProjectResponseSchema.parse(res.json).project;
}

const listed = async () =>
  ListProjectsResponseSchema.parse((await app.call("GET", "/projects")).json).projects;

const errorOf = (res: { status: number; json: unknown }) => ({
  status: res.status,
  ...ApiErrorSchema.parse(res.json).error,
});

/** A tree in the project whose first turn runs `steps`. */
async function startTree(projectId: string, steps: readonly ScriptedStep[]) {
  app.fake.script([{ steps, usage: null }]);
  const res = await app.call("POST", "/roots", {
    requestId: requestId(),
    repoPath: repo.path,
    projectId,
    message: "Go",
  });
  expect(res.status).toBe(200);
  return CreateTreeResponseSchema.parse(res.json).tree;
}

beforeEach(async () => {
  dir = await tempDir("pi-canopy-projects-");
  work = join(dir, "work");
  repo = await createTempRepo(join(work, "app"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

describe("POST /projects", () => {
  it("adds a repo under its folder name and checked-out branch", async () => {
    await boot();
    const project = await added(repo.path);
    expect(project).toMatchObject({
      path: repo.path,
      name: "app",
      baseBranch: "main",
      branch: "main",
      shortSha: repo.git("rev-parse", "--short", "HEAD").trim(),
      needsYou: 0,
      pathMissing: false,
    });
    expect(await listed()).toEqual([project]);
  });

  it("answers a repeated requestId with the same project", async () => {
    await boot();
    const body = { requestId: "same", path: repo.path };
    const first = await app.call("POST", "/projects", body);
    const again = await app.call("POST", "/projects", body);
    expect(again.status).toBe(200);
    expect(again.json).toEqual(first.json);
    expect(await listed()).toHaveLength(1);
  });

  it("adds one project when two requests for a path race", async () => {
    await boot();
    const statuses = (await Promise.all([add(repo.path), add(repo.path)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409]);
    expect(await listed()).toHaveLength(1);
  });

  it("refuses a folder that is not a repo, a missing path and an unknown branch", async () => {
    await boot();
    await mkdir(join(work, "plain"));
    for (const res of [
      await add(join(work, "plain")),
      await add(join(work, "gone")),
      await add(repo.path, { baseBranch: "nope" }),
    ]) {
      expect(errorOf(res)).toMatchObject({ status: 400, code: "repo_invalid" });
    }
    expect(await listed()).toEqual([]);
  });

  it("refuses the same path, a nested repo, a parent repo and a symlink to a project", async () => {
    await boot();
    const inner = await createTempRepo(join(repo.path, "packages", "inner"));
    await createTempRepo(work);
    await symlink(repo.path, join(dir, "alias"));
    await added(repo.path);
    for (const path of [repo.path, inner.path, work, join(dir, "alias")]) {
      expect(errorOf(await add(path))).toMatchObject({ status: 409, code: "conflict" });
    }
  });

  it("refuses a canopy worktree", async () => {
    await boot();
    const path = join(dir, "data", "worktrees", "node-1");
    repo.git("worktree", "add", "--quiet", "-b", "node-1", path);
    expect(errorOf(await add(path))).toMatchObject({ status: 409, code: "conflict" });
  });
});

describe("PATCH and DELETE /projects/:id", () => {
  it("renames, changes the base branch and refuses a branch that does not exist", async () => {
    await boot();
    repo.git("branch", "dev");
    const { id } = await added(repo.path);
    const patch = (body: object) =>
      app.call("PATCH", `/projects/${id}`, { requestId: requestId(), ...body });
    const res = await patch({ name: "Studio", baseBranch: "dev" });
    expect(ProjectResponseSchema.parse(res.json).project).toMatchObject({
      name: "Studio",
      baseBranch: "dev",
    });
    expect(errorOf(await patch({ baseBranch: "nope" }))).toMatchObject({
      status: 400,
      code: "repo_invalid",
    });
    expect((await listed())[0]).toMatchObject({ name: "Studio", baseBranch: "dev" });
  });

  it("removes a project and restores it with its old id, name and settings", async () => {
    await boot();
    const { id } = await added(repo.path, { name: "Studio" });
    const settings = app.settings.settings();
    const saved = settings.projectSettings(id);
    if (saved === undefined) throw new Error("no settings");
    settings.putProjectSettings({ id, settings: { ...saved, driverWaveCap: 9 } });

    const body = { requestId: requestId() };
    expect((await app.call("DELETE", `/projects/${id}`, body)).status).toBe(200);
    expect(await listed()).toEqual([]);
    expect((await stat(repo.path)).isDirectory()).toBe(true);
    expect(errorOf(await app.call("GET", `/projects/${id}/branches`)).status).toBe(404);

    expect(await added(repo.path)).toMatchObject({ id, name: "Studio" });
    expect(settings.projectSettings(id)).toMatchObject({ driverWaveCap: 9 });
  });

  it("refuses to remove a project with a running thread until Stop all", async () => {
    await boot();
    const { id, name } = await added(repo.path);
    const tree = await startTree(id, [{ kind: "hold" }]);
    const remove = () => app.call("DELETE", `/projects/${id}`, { requestId: requestId() });

    await vi.waitFor(async () => {
      expect(errorOf(await remove())).toMatchObject({
        status: 409,
        code: "project_busy",
        message: `${name} has live work. Stop it before you remove the project.`,
        liveThreads: [{ id: tree.id, rootId: tree.id, reason: "running" }],
      });
    });
    const stopped = await app.call("POST", `/projects/${id}/stop-all`, { requestId: requestId() });
    expect(StopAllProjectResponseSchema.parse(stopped.json)).toEqual({
      ok: true,
      aborted: [tree.id],
      dequeued: [],
    });
    await vi.waitFor(async () => expect((await remove()).status).toBe(200));
  });

  it("names a compacting thread as running, and Stop all stops it", async () => {
    await boot();
    const { id } = await added(repo.path);
    const tree = await startTree(id, []);
    const sessionId = app.trees.parts().records.getThread(tree.id)?.sessionId;
    if (sessionId == null) throw new Error("no session");
    const remove = () => app.call("DELETE", `/projects/${id}`, { requestId: requestId() });
    await vi.waitFor(async () =>
      expect(await app.fake.activity({ sessionId })).toMatchObject({ value: { kind: "idle" } }),
    );
    app.fake.startCompaction({ sessionId });
    expect(errorOf(await remove())).toMatchObject({
      code: "project_busy",
      liveThreads: [{ id: tree.id, reason: "running" }],
    });
    const stopped = await app.call("POST", `/projects/${id}/stop-all`, { requestId: requestId() });
    expect(StopAllProjectResponseSchema.parse(stopped.json).aborted).toEqual([tree.id]);
    expect((await remove()).status).toBe(200);
  });

  it("names a background run as the live work", async () => {
    await boot();
    const { id } = await added(repo.path);
    const tree = await startTree(id, [
      { kind: "background", runId: "bg-1", runKind: "subagent", label: "Scout" },
    ]);
    await vi.waitFor(async () => {
      const res = await app.call("DELETE", `/projects/${id}`, { requestId: requestId() });
      expect(errorOf(res)).toMatchObject({
        code: "project_busy",
        liveThreads: [{ id: tree.id, reason: "background_run" }],
      });
    });
  });
});

describe("GET /projects", () => {
  it("counts the threads that need the user", async () => {
    await boot();
    const { id } = await added(repo.path);
    await startTree(id, [
      {
        kind: "toolCall",
        name: "ask_user",
        toolKind: "other",
        paths: [],
        args: { question: "Which one?" },
        output: "",
      },
    ]);
    await vi.waitFor(async () => expect((await listed())[0]?.needsYou).toBe(1));
  });

  it("sends every project's count on the projects topic, and again when one changes", async () => {
    await boot();
    const { id } = await added(repo.path);
    const quiet = await added((await createTempRepo(join(work, "quiet"))).path);
    const sent: Record<string, number>[] = [];
    const stop = await app.topics.start({ topic: "projects" }, (message) => {
      const { projects } = ProjectsNeedsYouMessageSchema.parse(message);
      sent.push(Object.fromEntries(projects.map((each) => [each.projectId, each.needsYou])));
    });
    expect(sent).toEqual([{ [id]: 0, [quiet.id]: 0 }]);

    const tree = await startTree(id, [
      {
        kind: "toolCall",
        name: "ask_user",
        toolKind: "other",
        paths: [],
        args: { question: "Which one?" },
        output: "",
      },
    ]);
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ [id]: 1, [quiet.id]: 0 }));

    const { records } = app.trees.parts();
    records.updateThread({ id: tree.id, patch: { archived: true } });
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ [id]: 0, [quiet.id]: 0 }));
    expect(sent).toHaveLength(3);

    stop?.();
    records.updateThread({ id: tree.id, patch: { archived: false } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent).toHaveLength(3);
  });

  it("marks a project whose folder is gone", async () => {
    await boot();
    await added(repo.path);
    await removeDir(repo.path);
    expect((await listed())[0]).toMatchObject({ pathMissing: true, branch: null, shortSha: null });
  });
});

describe("branches, folders and archives", () => {
  it("lists the local branches and the checked-out one", async () => {
    await boot();
    repo.git("branch", "dev");
    const { id } = await added(repo.path);
    const res = await app.call("GET", `/projects/${id}/branches`);
    const { branches, current } = ListBranchesResponseSchema.parse(res.json);
    expect([...branches].sort()).toEqual(["dev", "main"]);
    expect(current).toBe("main");
  });

  it("lists the browse roots, then a root's folders", async () => {
    await boot();
    await mkdir(join(work, ".hidden"));
    await mkdir(join(work, "plain"));
    const roots = BrowseFsResponseSchema.parse((await app.call("GET", "/fs/browse")).json);
    expect(roots).toMatchObject({ path: null, parent: null, entries: [{ path: work }] });
    const res = await app.call("GET", `/fs/browse?path=${encodeURIComponent(work)}`);
    expect(BrowseFsResponseSchema.parse(res.json)).toEqual({
      path: work,
      parent: null,
      entries: [
        { name: "app", path: repo.path, isGit: true },
        { name: "plain", path: join(work, "plain"), isGit: false },
      ],
    });
  });

  it("searches the browse roots by name, and refuses an empty search", async () => {
    await boot();
    const res = await app.call("GET", "/fs/search?text=ap");
    expect(SearchFsResponseSchema.parse(res.json).entries).toEqual([
      { name: "app", path: repo.path, isGit: true },
    ]);
    expect((await app.call("GET", "/fs/search?text=")).status).toBe(400);
  });

  it("tells a folder's git state and Pi setup, and lists the repos changed last", async () => {
    await boot();
    // The machine's own ignore file may skip `.pi/`.
    repo.git("config", "core.excludesFile", "/dev/null");
    await repo.write("AGENTS.md", "# Rules\n");
    await repo.write(".agents/skills/ship/SKILL.md", "ship\n");
    await repo.write(".pi/skills/ship/SKILL.md", "the same skill\n");
    await repo.write(".pi/extensions/hello.ts", "export {};\n");
    repo.commit("second: with setup");
    const secret = "hunter2";
    repo.git("remote", "add", "origin", `https://me:${secret}@github.com/me/app.git`);
    await repo.write("README.md", "changed\n");
    await repo.write("new.txt", "new\n");

    const res = await app.call("GET", `/fs/folder?path=${encodeURIComponent(repo.path)}`);
    expect(JSON.stringify(res.json)).not.toContain(secret);
    expect(FolderFactsSchema.parse(res.json)).toMatchObject({
      name: "app",
      path: repo.path,
      git: {
        branch: "main",
        ahead: null,
        behind: null,
        uncommitted: 2,
        lastCommit: { subject: "second: with setup" },
        remote: "github.com/me/app",
        files: 5,
      },
      setup: { guide: "AGENTS.md", skills: 1, extensions: 1 },
    });

    await mkdir(join(work, "plain"));
    const plain = await app.call(
      "GET",
      `/fs/folder?path=${encodeURIComponent(join(work, "plain"))}`,
    );
    expect(FolderFactsSchema.parse(plain.json)).toMatchObject({
      git: null,
      setup: { guide: null, skills: 0, extensions: 0 },
    });
    const recent = RecentReposResponseSchema.parse((await app.call("GET", "/fs/recent")).json);
    expect(recent.entries.map((entry) => entry.path)).toEqual([repo.path]);
  });

  it("tells about a project outside the browse roots, and about no other folder there", async () => {
    await boot();
    const outside = await createTempRepo(join(dir, "outside"));
    await outside.write("a.txt", "a\n");
    outside.commit("one");
    const facts = () => app.call("GET", `/fs/folder?path=${encodeURIComponent(outside.path)}`);
    expect((await facts()).status).toBe(403);
    await added(outside.path);
    expect((await facts()).status).toBe(200);
  });

  it("does not follow a symlink out of the browse roots", async () => {
    await boot();
    const outside = join(dir, "outside");
    await mkdir(outside);
    await symlink(outside, join(work, "escape"));

    const top = await app.call("GET", `/fs/browse?path=${encodeURIComponent(work)}`);
    const names = BrowseFsResponseSchema.parse(top.json).entries.map((entry) => entry.name);
    expect(names).toEqual(["app"]);
    for (const path of [outside, join(work, "escape"), join(work, "..", "outside")]) {
      const res = await app.call("GET", `/fs/browse?path=${encodeURIComponent(path)}`);
      expect(errorOf(res)).toMatchObject({ status: 403, code: "invalid" });
    }
    const init = await app.call("POST", "/fs/git-init", {
      requestId: requestId(),
      path: join(work, "escape", "new"),
    });
    expect(errorOf(init)).toMatchObject({ status: 403, code: "invalid" });
    await expect(stat(join(outside, "new"))).rejects.toThrow("ENOENT");
  });

  it("makes a new repo that can be added", async () => {
    await boot();
    const path = join(work, "new", "thing");
    const res = await app.call("POST", "/fs/git-init", { requestId: requestId(), path });
    expect(GitInitResponseSchema.parse(res.json).entry).toEqual({
      name: "thing",
      path,
      isGit: true,
    });
    expect(await added(path)).toMatchObject({ baseBranch: "main", shortSha: null });
  });

  it("has no archived trees yet", async () => {
    await boot();
    expect((await app.call("GET", "/archive/roots")).json).toEqual({ roots: [] });
  });
});
