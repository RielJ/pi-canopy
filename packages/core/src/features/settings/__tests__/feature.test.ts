/**
 * The settings routes on a real server with a temp `canopy.sqlite`. The check rules run a small
 * script in place of pi-check, so no test reads the real home folder.
 */
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import type { ProjectSettingsView } from "@pi-canopy/shared/settings/project-settings";
import {
  GlobalSettingsResponseSchema,
  ProjectSettingsResponseSchema,
} from "@pi-canopy/shared/settings/settings-routes";
import { ProjectResponseSchema } from "@pi-canopy/shared/projects/project-requests";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootProjects, type ProjectsTestServer } from "@/features/projects/testing";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "@/lib/git/testing/temp-repo";
import { findPiCheckBin } from "../pi-check-bin";

let dir: string;
let repo: TempRepo;
let app: ProjectsTestServer;
let projectId: string;

const settingsPath = () => `/projects/${projectId}/settings`;
const checksPath = () => `/projects/${projectId}/check-config`;

const readProject = async (): Promise<ProjectSettingsView> =>
  ProjectSettingsResponseSchema.parse((await app.call("GET", settingsPath())).json).settings;
const putProject = (settings: unknown) =>
  app.call("PUT", settingsPath(), { requestId: "put", settings });
const readGlobal = async () =>
  GlobalSettingsResponseSchema.parse((await app.call("GET", "/settings")).json).settings;

const errorOf = (res: { status: number; json: unknown }) => ({
  status: res.status,
  ...ApiErrorSchema.parse(res.json).error,
});

/** Boots on the same data folder and adds the project, or finds it again. */
async function boot(piCheckBin?: string): Promise<void> {
  app = await bootProjects({ dir, ...(piCheckBin === undefined ? {} : { piCheckBin }) });
  const res = await app.call("POST", "/projects", { requestId: "add", path: repo.path });
  projectId = ProjectResponseSchema.parse(res.json).project.id;
}

async function reopen(): Promise<void> {
  await app.server.close();
  await boot();
}

/** A pi-check that keeps the rules in `checks.json` in the repo and refuses `reuse: false`. */
async function fakePiCheck(): Promise<string> {
  const path = join(dir, "pi-check");
  await writeFile(
    path,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const after = (flag) => args[args.indexOf(flag) + 1];
const file = after("--repo") + "/checks.json";
if (args[1] === "set") {
  if (JSON.parse(after("--values")).reuse === false) {
    process.stderr.write("reuse cannot be off\\n");
    process.exit(2);
  }
  fs.writeFileSync(file, after("--values"));
} else {
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  process.stdout.write(JSON.stringify({ repo: saved, errors: [] }));
}
`,
  );
  await chmod(path, 0o755);
  return path;
}

beforeEach(async () => {
  dir = await tempDir("pi-canopy-settings-");
  repo = await createTempRepo(join(dir, "app"));
  await repo.write("README.md", "one\n");
  repo.commit("first");
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

describe("project settings", () => {
  it("starts with the defaults and the record's name and base branch", async () => {
    await boot();
    expect(await readProject()).toEqual({
      harness: "pi",
      name: "app",
      baseBranch: "main",
      driverWaveCap: 5,
      runCommands: [],
      readFolders: [],
      previews: [],
      checkCommands: {},
      worktreeSetup: { install: null, copyFiles: [] },
      skills: {},
      extensions: {},
    });
  });

  it("keeps saved settings after the store reopens, and writes the name to the project", async () => {
    await boot();
    repo.git("branch", "dev");
    const settings: ProjectSettingsView = {
      ...(await readProject()),
      name: "Studio",
      baseBranch: "dev",
      defaultModel: { provider: "anthropic", id: "claude" },
      buildLimit: 3,
      runCommands: [["pnpm", "test"]],
      skills: { tdd: "auto" },
    };
    const res = await putProject(settings);
    expect(ProjectSettingsResponseSchema.parse(res.json).settings).toEqual(settings);
    await reopen();
    expect(await readProject()).toEqual(settings);
    expect((await app.call("GET", "/projects")).json).toMatchObject({
      projects: [{ id: projectId, name: "Studio", baseBranch: "dev" }],
    });
  });

  it("writes nothing when the settings are invalid", async () => {
    await boot();
    const before = await readProject();
    const invalid = await putProject({ ...before, name: "Studio", buildLimit: 0 });
    expect(errorOf(invalid)).toMatchObject({ status: 400, code: "bad_request" });
    const branch = await putProject({ ...before, name: "Studio", baseBranch: "nope" });
    expect(errorOf(branch)).toMatchObject({ status: 400, code: "repo_invalid" });
    expect(await readProject()).toEqual(before);
  });

  it("saves other settings when the base branch has been deleted since", async () => {
    await boot();
    repo.git("branch", "dev");
    const before = await readProject();
    expect((await putProject({ ...before, baseBranch: "dev" })).status).toBe(200);
    repo.git("branch", "-D", "dev");
    const res = await putProject({ ...before, baseBranch: "dev", driverWaveCap: 7 });
    expect(res.status).toBe(200);
  });

  it("answers 404 for a removed project", async () => {
    await boot();
    const settings = await readProject();
    await app.call("DELETE", `/projects/${projectId}`, { requestId: "rm" });
    for (const res of [await app.call("GET", settingsPath()), await putProject(settings)]) {
      expect(errorOf(res)).toMatchObject({ status: 404, code: "not_found" });
    }
  });
});

describe("global settings", () => {
  it("keeps saved settings after the store reopens and writes nothing invalid", async () => {
    await boot();
    expect(await readGlobal()).toEqual({
      harness: "pi",
      buildCap: 6,
      defaultMode: "discuss",
      skills: {},
      extensions: {},
    });
    const settings = { ...(await readGlobal()), buildCap: 4, browseRoots: [dir] };
    const put = (value: unknown) =>
      app.call("PUT", "/settings", { requestId: "put", settings: value });
    expect((await put(settings)).json).toEqual({ settings });
    expect(errorOf(await put({ ...settings, buildCap: 0 }))).toMatchObject({ code: "bad_request" });
    await reopen();
    expect(await readGlobal()).toEqual(settings);
  });
});

describe("check rules", () => {
  it("are unavailable without pi-check", async () => {
    await boot();
    expect((await app.call("GET", checksPath())).json).toEqual({
      available: false,
      config: {},
      errors: [],
    });
    const put = await app.call("PUT", checksPath(), { requestId: "c", config: { reuse: true } });
    expect(errorOf(put)).toMatchObject({ status: 503, code: "catalog_unavailable" });
  });

  it("are saved and read by pi-check, with its message when it refuses", async () => {
    await boot(await fakePiCheck());
    const put = (config: object) => app.call("PUT", checksPath(), { requestId: "c", config });
    const saved = { available: true, config: { reuse: true, keyEnv: ["CI"] }, errors: [] };
    expect((await put(saved.config)).json).toEqual(saved);
    expect(errorOf(await put({ reuse: false })).message).toBe("reuse cannot be off");
    expect((await app.call("GET", checksPath())).json).toEqual(saved);
  });

  it("says why pi-check's answer cannot be read", async () => {
    await boot(process.execPath);
    const { json } = await app.call("GET", checksPath());
    expect(json).toMatchObject({ available: false, config: {}, errors: [expect.any(String)] });
  });
});

describe("findPiCheckBin", () => {
  it("prefers PI_CHECK_BIN, falls back to PATH, and stops at off", async () => {
    await boot();
    const bin = await fakePiCheck();
    const home = join(dir, "home");
    const env = { PATH: dir };
    expect(findPiCheckBin({ home, env })).toBe(bin);
    expect(findPiCheckBin({ home, env: { PI_CHECK_BIN: bin } })).toBe(bin);
    expect(findPiCheckBin({ home, env: { ...env, PI_CHECK_BIN: "/gone/pi-check" } })).toBe(bin);
    expect(findPiCheckBin({ home, env: { ...env, PI_CHECK_BIN: "off" } })).toBeUndefined();
    expect(findPiCheckBin({ home, env: { PATH: "" } })).toBeUndefined();
  });
});
