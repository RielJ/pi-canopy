import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BrowseFsResponseSchema,
  GlobalSettingsResponseSchema,
  ListBranchesResponseSchema,
  ListProjectsResponseSchema,
  ProjectCheckConfigResponseSchema,
  ProjectResponseSchema,
  ProjectSettingsResponseSchema,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature } from "@/features/threads/feature";
import { createTestRepo } from "@/features/threads/testing";
import { createProjectsFeature } from "./feature";
import { TEST_GIT_ENV } from "@/lib/git/test-git-env";

let dir: string;
let server: CanopyServer;
let token: string;

let projects: ReturnType<typeof createProjectsFeature>;

async function call(method: string, path: string, body?: unknown) {
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as unknown };
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "canopy-projects-")));
  const threads = createThreadsFeature();
  projects = createProjectsFeature({ threads });
  server = await bootTestServer({ dir, features: [modelsFeature, threads, projects] });
  ({ token } = await pair(server));
});

afterEach(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("project registry", () => {
  it("adds, lists, updates and replays an add by requestId", async () => {
    const repo = await createTestRepo(join(dir, "repos", "alpha"));
    const added = await call("POST", "/projects", { requestId: "r1", path: repo.path });
    expect(added.status).toBe(201);
    const { project } = ProjectResponseSchema.parse(added.json);
    expect(project).toMatchObject({
      path: repo.path,
      name: "alpha",
      baseBranch: "main",
      branch: "main",
      pathMissing: false,
    });

    const replay = ProjectResponseSchema.parse(
      (await call("POST", "/projects", { requestId: "r1", path: repo.path })).json,
    );
    expect(replay.project.id).toBe(project.id);
    const again = await call("POST", "/projects", { requestId: "r2", path: repo.path });
    expect(again.status).toBe(409);

    const renamed = await call("PATCH", `/projects/${project.id}`, {
      requestId: "r3",
      name: "Alpha",
      touch: true,
    });
    expect(ProjectResponseSchema.parse(renamed.json).project.name).toBe("Alpha");
    const settings = ProjectSettingsResponseSchema.parse(
      (await call("GET", `/projects/${project.id}/settings`)).json,
    );
    expect(settings.settings).toMatchObject({ name: "Alpha", baseBranch: "main" });

    const list = ListProjectsResponseSchema.parse((await call("GET", "/projects")).json);
    expect(list.projects.map((p) => p.name)).toEqual(["Alpha"]);
  });

  it("refuses non-git, nested and worktree paths", async () => {
    const plain = join(dir, "plain");
    await mkdir(plain);
    expect((await call("POST", "/projects", { requestId: "a", path: plain })).status).toBe(400);

    const outer = await createTestRepo(join(dir, "outer"));
    expect((await call("POST", "/projects", { requestId: "b", path: outer.path })).status).toBe(
      201,
    );
    const inner = await createTestRepo(join(outer.path, "inner"));
    expect((await call("POST", "/projects", { requestId: "c", path: inner.path })).status).toBe(
      409,
    );

    const worktree = await createTestRepo(join(dir, "x", ".pi", "git-worktrees", "wt"));
    expect((await call("POST", "/projects", { requestId: "d", path: worktree.path })).status).toBe(
      409,
    );
  });

  it("writes project and global settings files; buildLimit may exceed buildCap", async () => {
    const repo = await createTestRepo(join(dir, "repo"));
    const { project } = ProjectResponseSchema.parse(
      (await call("POST", "/projects", { requestId: "r", path: repo.path })).json,
    );
    await writeFile(join(dir, "config", "config.json"), JSON.stringify({ port: 7420 }));
    const global = await call("PUT", "/settings", {
      requestId: "g",
      settings: { buildCap: 3, browseRoots: [dir] },
    });
    expect(GlobalSettingsResponseSchema.parse(global.json).settings.buildCap).toBe(3);
    const config = JSON.parse(await readFile(join(dir, "config", "config.json"), "utf8"));
    expect(config).toMatchObject({ port: 7420, settings: { buildCap: 3 } });

    // buildCap is only the default: a project may run more builds at once.
    const above = await call("PUT", `/projects/${project.id}/settings`, {
      requestId: "p1",
      settings: { name: "repo", baseBranch: "main", buildLimit: 4 },
    });
    expect(ProjectSettingsResponseSchema.parse(above.json).settings.buildLimit).toBe(4);
    const ok = await call("PUT", `/projects/${project.id}/settings`, {
      requestId: "p2",
      settings: { name: "renamed", baseBranch: "main", buildLimit: 2, skills: { tdd: false } },
    });
    expect(ProjectSettingsResponseSchema.parse(ok.json).settings.buildLimit).toBe(2);
    const file = JSON.parse(
      await readFile(join(dir, "config", "projects", `${project.id}.json`), "utf8"),
    );
    expect(file).toMatchObject({ name: "renamed", buildLimit: 2 });

    // A bad file is reported, not crashed on: GET falls back to defaults.
    await writeFile(join(dir, "config", "projects", `${project.id}.json`), "{nope");
    const fallback = await call("GET", `/projects/${project.id}/settings`);
    expect(fallback.status).toBe(200);
    expect(ProjectSettingsResponseSchema.parse(fallback.json).settings.name).toBe("renamed");
  });

  it("reports pi-check project config as unavailable when no shared runtime is configured", async () => {
    const repo = await createTestRepo(join(dir, "repo-checks"));
    const { project } = ProjectResponseSchema.parse(
      (await call("POST", "/projects", { requestId: "checks", path: repo.path })).json,
    );
    const previous = process.env.PI_CHECK_BIN;
    process.env.PI_CHECK_BIN = "off";
    try {
      const got = await call("GET", `/projects/${project.id}/check-config`);
      expect(got.status).toBe(200);
      expect(ProjectCheckConfigResponseSchema.parse(got.json)).toEqual({
        available: false,
        config: {},
        errors: [],
      });
      const put = await call("PUT", `/projects/${project.id}/check-config`, {
        requestId: "checks-put",
        config: { reuse: false },
      });
      expect(put.status).toBe(503);
    } finally {
      if (previous === undefined) delete process.env.PI_CHECK_BIN;
      else process.env.PI_CHECK_BIN = previous;
    }
  });

  it("reads old `package:<source>` extension switches as `package:user:<source>` (install §9)", async () => {
    const repo = await createTestRepo(join(dir, "repo"));
    const { project } = ProjectResponseSchema.parse(
      (await call("POST", "/projects", { requestId: "r", path: repo.path })).json,
    );
    await writeFile(
      join(dir, "config", "config.json"),
      JSON.stringify({ settings: { extensions: { "package:npm:a": true, "global:g": true } } }),
    );
    await mkdir(join(dir, "config", "projects"), { recursive: true });
    await writeFile(
      join(dir, "config", "projects", `${project.id}.json`),
      JSON.stringify({
        name: "repo",
        baseBranch: "main",
        extensions: { "package:npm:b": false, "package:npm:c": true, "package:user:npm:c": false },
      }),
    );

    const global = GlobalSettingsResponseSchema.parse((await call("GET", "/settings")).json);
    expect(global.settings.extensions).toEqual({ "package:user:npm:a": true, "global:g": true });
    const own = ProjectSettingsResponseSchema.parse(
      (await call("GET", `/projects/${project.id}/settings`)).json,
    );
    expect(own.settings.extensions).toEqual({
      "package:user:npm:b": false,
      "package:user:npm:c": false,
    });
  });
});

describe("saved run commands", () => {
  it("adds an approved argv once, keeps it across a settings save, and refuses a removed project", async () => {
    const repo = await createTestRepo(join(dir, "repo"));
    const { project } = ProjectResponseSchema.parse(
      (await call("POST", "/projects", { requestId: "r", path: repo.path })).json,
    );
    const argv = ["pnpm", "--filter", "frontend", "test:unit"];
    const service = projects.service();
    expect((await service.addRunCommand(project.id, argv)).kind).toBe("ok");
    expect((await service.addRunCommand(project.id, argv)).kind).toBe("ok");
    expect((await service.projectSettings(project.id))?.runCommands).toEqual([argv]);

    const got = ProjectSettingsResponseSchema.parse(
      (await call("GET", `/projects/${project.id}/settings`)).json,
    );
    expect(got.settings.runCommands).toEqual([argv]);
    // The settings page saves the whole object back; the list survives it.
    await call("PUT", `/projects/${project.id}/settings`, {
      requestId: "p",
      settings: { ...got.settings, buildLimit: 2 },
    });
    expect((await service.projectSettings(project.id))?.runCommands).toEqual([argv]);

    await service.setRemoved(project.id, true);
    expect((await service.addRunCommand(project.id, ["pnpm", "lint"])).kind).toBe("not_found");
  });
});

describe("GET /projects/:id/branches", () => {
  it("lists local branches, most recent commit first, and the checked-out branch", async () => {
    const repo = await createTestRepo(join(dir, "repo"));
    const commitAt = (date: string, message: string) =>
      execFileSync("git", ["commit", "--quiet", "--no-gpg-sign", "--allow-empty", "-m", message], {
        cwd: repo.path,
        env: {
          ...TEST_GIT_ENV,
          GIT_COMMITTER_DATE: date,
          GIT_AUTHOR_DATE: date,
        },
      });
    repo.git("checkout", "--quiet", "-b", "feature");
    commitAt("2090-01-01 00:00:00 +0000", "newest");
    repo.git("checkout", "--quiet", "-b", "old", "main");
    commitAt("2000-01-01 00:00:00 +0000", "oldest");
    repo.git("checkout", "--quiet", "main");
    const { project } = ProjectResponseSchema.parse(
      (await call("POST", "/projects", { requestId: "r", path: repo.path })).json,
    );

    const listed = await call("GET", `/projects/${project.id}/branches`);
    expect(listed.status).toBe(200);
    // `main`'s only commit is from now: between 2000 and 2090.
    expect(ListBranchesResponseSchema.parse(listed.json)).toEqual({
      branches: ["feature", "main", "old"],
      current: "main",
    });

    await rm(repo.path, { recursive: true, force: true });
    expect((await call("GET", `/projects/${project.id}/branches`)).json).toEqual({
      branches: [],
      current: null,
    });

    expect((await call("DELETE", `/projects/${project.id}`, { requestId: "d" })).status).toBe(200);
    expect((await call("GET", `/projects/${project.id}/branches`)).status).toBe(404);
    expect((await call("GET", "/projects/nope/branches")).status).toBe(404);
  });
});

describe("folder browser", () => {
  beforeEach(async () => {
    await mkdir(join(dir, "config"), { recursive: true });
    await writeFile(
      join(dir, "config", "config.json"),
      JSON.stringify({ settings: { browseRoots: [join(dir, "home")] } }),
    );
  });

  it("lists only directories under the browse roots, after realpath", async () => {
    const home = join(dir, "home");
    await createTestRepo(join(home, "repo"));
    await mkdir(join(home, "plain"));
    await writeFile(join(home, "file.txt"), "x");
    await mkdir(join(dir, "outside"));
    await symlink(join(dir, "outside"), join(home, "escape"));

    const roots = BrowseFsResponseSchema.parse((await call("GET", "/fs/browse")).json);
    expect(roots.entries.map((e) => e.path)).toEqual([home]);

    const listed = BrowseFsResponseSchema.parse(
      (await call("GET", `/fs/browse?path=${encodeURIComponent(home)}`)).json,
    );
    expect(listed.entries.map((e) => [e.name, e.isGit])).toEqual([
      ["plain", false],
      ["repo", true],
    ]);
    expect(listed.parent).toBeNull();

    const escaped = await call(
      "GET",
      `/fs/browse?path=${encodeURIComponent(join(home, "escape"))}`,
    );
    expect(escaped.status).toBe(403);
  });

  it("git init creates the folder on branch main, and refuses outside the roots", async () => {
    await mkdir(join(dir, "home"), { recursive: true });
    const target = join(dir, "home", "new", "proj");
    const res = await call("POST", "/fs/git-init", { requestId: "i", path: target });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ entry: { path: target, isGit: true } });
    const head = await readFile(join(target, ".git", "HEAD"), "utf8");
    expect(head.trim()).toBe("ref: refs/heads/main");

    await mkdir(join(dir, "elsewhere"), { recursive: true });
    await symlink(join(dir, "elsewhere"), join(dir, "home", "link"));
    const outside = await call("POST", "/fs/git-init", {
      requestId: "j",
      path: join(dir, "home", "link", "x"),
    });
    expect(outside.status).toBe(403);
    await expect(stat(join(dir, "elsewhere", "x"))).rejects.toThrow("ENOENT");
  });
});
