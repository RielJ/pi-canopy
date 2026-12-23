/** Project setup on a real server and a real git repo: what is detected, saved and kept. */
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import {
  type ProjectSetupView,
  ProjectSetupViewSchema,
} from "@pi-canopy/shared/project-setup/project-setup";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import { ProjectSettingsResponseSchema } from "@pi-canopy/shared/settings/settings-routes";
import { CreateTreeResponseSchema } from "@pi-canopy/shared/tree/tree-routes";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootProjects, type ProjectsTestServer } from "@/features/projects/testing";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { detectSetup } from "../detect-setup";

let dir: string;
let repo: TempRepo;

beforeEach(async () => {
  dir = await tempDir("canopy-setup-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("README.md", "hello\n");
  repo.commit("first");
});
afterEach(() => removeDir(dir));

describe("detectSetup", () => {
  it("proposes nothing for a repo with no known files", async () => {
    expect(await detectSetup(repo.path)).toEqual([]);
  });

  it("takes a recipe over a script, and names the file and line of each", async () => {
    await repo.write("justfile", "version := '1'\n\ntest *args:\n  bun test\n");
    await repo.write(
      "package.json",
      '{\n  "scripts": {\n    "test": "vitest",\n    "lint": "oxlint",\n    "type-check": "tsc"\n  }\n}\n',
    );
    await repo.write("bun.lock", "{}\n");
    expect(await detectSetup(repo.path)).toEqual([
      { field: "test", value: "just test", source: "justfile:3" },
      { field: "lint", value: "bun run lint", source: "package.json:4" },
      { field: "typecheck", value: "bun run type-check", source: "package.json:5" },
      { field: "install", value: "bun install --frozen-lockfile", source: "bun.lock" },
    ]);
  });

  it("skips the test script npm init writes, and a package.json that does not parse", async () => {
    const script = 'echo \\"Error: no test specified\\" && exit 1';
    await repo.write("package.json", `{ "scripts": { "test": "${script}" } }`);
    expect(await detectSetup(repo.path)).toEqual([]);
    await repo.write("package.json", "{ not json");
    expect(await detectSetup(repo.path)).toEqual([]);
  });

  it("lists env files git ignores, not committed ones or those in an ignored folder", async () => {
    await repo.write(".gitignore", ".env*\n!.env.example\nnode_modules\n");
    await repo.write(".env.example", "KEY=\n");
    repo.commit("ignore env files");
    await repo.write(".env", "KEY=1\n");
    await repo.write("packages/web/.env.local", "KEY=2\n");
    await repo.write("node_modules/dep/.env", "KEY=3\n");
    const found = await detectSetup(repo.path);
    expect(found.map(({ field, value }) => [field, value]).toSorted()).toEqual([
      ["copyFile", ".env"],
      ["copyFile", "packages/web/.env.local"],
    ]);
  });
});

describe("the setup routes", () => {
  let app: ProjectsTestServer;
  let projectId: string;

  async function boot(): Promise<void> {
    app = await bootProjects({ dir });
    const res = await app.call("POST", "/projects", { requestId: "add", path: repo.path });
    projectId = ProjectResponseSchema.parse(res.json).project.id;
  }
  beforeEach(boot);
  afterEach(() => app.server.close());

  const path = () => `/projects/${projectId}/setup`;
  const read = async (): Promise<ProjectSetupView> =>
    ProjectSetupViewSchema.parse((await app.call("GET", path())).json);
  const put = (body: object) => app.call("PUT", path(), { requestId: "put", ...body });

  it("opens the setup of an added project, with no harness chosen yet", async () => {
    const view = await read();
    expect(view).toMatchObject({ phase: "setup", defaultHarness: null, checks: {} });
    expect(view.steps[0]).toMatchObject({ owner: "core", step: "harness", status: "todo" });
    expect(view.steps.slice(-2).map(({ step }) => step)).toEqual(["checks", "worktree"]);
  });

  it("keeps what each step saved after a restart, in the settings too", async () => {
    const worktree = { install: "bun install", copyFiles: [".env"] };
    const res = await put({
      defaultHarness: "pi",
      checks: { test: "just test" },
      worktree,
      steps: [{ step: "checks", status: "skipped" }],
      phase: "paused",
    });
    expect(res.status).toBe(200);
    await app.server.close();
    await boot();

    const view = await read();
    expect(view).toMatchObject({
      phase: "paused",
      defaultHarness: "pi",
      checks: { test: "just test" },
      worktree,
    });
    expect(view.steps.find(({ step }) => step === "harness")?.status).toBe("done");
    expect(view.steps.find(({ step }) => step === "checks")?.status).toBe("skipped");
    const saved = await app.call("GET", `/projects/${projectId}/settings`);
    expect(ProjectSettingsResponseSchema.parse(saved.json).settings).toMatchObject({
      checkCommands: { test: "just test" },
      worktreeSetup: worktree,
    });
  });

  it("saves the found commands on Finish later, but not the files, and keeps what was set", async () => {
    await repo.write("justfile", "test:\n  bun test\n\nlint:\n  oxlint\n");
    await repo.write("bun.lock", "{}\n");
    await repo.write(".gitignore", ".env\n");
    await repo.write(".env", "KEY=1\n");
    await put({ checks: { lint: "just check" } });
    await put({ phase: "paused" });
    expect(await read()).toMatchObject({
      phase: "paused",
      checks: { test: "just test", lint: "just check" },
      worktree: { install: "bun install --frozen-lockfile", copyFiles: [] },
    });
  });

  it("refuses an unknown step and a file outside the repo, and saves nothing", async () => {
    const checks = { test: "just test" };
    const unknown = await put({ checks, steps: [{ step: "nope", status: "done" }] });
    expect(unknown.status).toBe(400);
    expect(ApiErrorSchema.parse(unknown.json).error.message).toBe("No setup step nope");
    for (const file of ["../secrets", "/etc/passwd", "~/.ssh/id_rsa", ".git/config"]) {
      const res = await put({ checks, worktree: { install: null, copyFiles: [file] } });
      expect({ file, status: res.status }).toEqual({ file, status: 400 });
    }
    expect((await read()).checks).toEqual({});
  });

  it("tells a new head the checks, and what went wrong with its folder", async () => {
    await put({
      checks: { test: "just test", typecheck: "just types" },
      worktree: { install: "echo registry is down; exit 1", copyFiles: [] },
    });
    const promptOf = async (mode: "build" | "discuss"): Promise<string> => {
      const settings = app.settings.settings();
      settings.putGlobalSettings({ ...settings.globalSettings(), defaultMode: mode });
      const res = await app.call("POST", "/roots", {
        requestId: mode,
        projectId,
        repoPath: repo.path,
        message: "hello",
      });
      const { tree } = CreateTreeResponseSchema.parse(res.json);
      const sessionId = app.trees.parts().records.getThread(tree.id)?.sessionId ?? null;
      if (sessionId === null) throw new Error(`no session for ${tree.id}`);
      return app.fake.store.sessions.get(sessionId)?.systemPrompt ?? "";
    };
    const checks = "This project's checks: test with `just test`, typecheck with `just types`.";
    const build = await promptOf("build");
    expect(build).toContain(checks);
    expect(build).toContain("registry is down");
    const discuss = await promptOf("discuss");
    expect(discuss).toContain(checks);
    expect(discuss).not.toContain("registry is down");
  });

  it("dismisses the prompt of an imported project and changes nothing else (PS-7)", async () => {
    await repo.write("justfile", "test:\n  bun test\n");
    app.server.store.db
      .prepare("UPDATE project_setups SET phase = 'imported', steps = ?")
      .run(JSON.stringify({ harness: "done" }));
    expect(await read()).toMatchObject({ phase: "imported", defaultHarness: "pi" });
    await put({ phase: "done" });
    expect(await read()).toMatchObject({ phase: "done", checks: {}, worktree: { install: null } });
  });

  it("treats a project from before setup existed as done", async () => {
    app.server.store.db.prepare("DELETE FROM project_setups").run();
    expect(await read()).toMatchObject({ phase: "done", defaultHarness: "pi" });
  });
});
