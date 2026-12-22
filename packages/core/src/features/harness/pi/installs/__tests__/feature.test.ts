/**
 * Install routes on a real server: with fake installers (target, global check, expiry, queue,
 * errors), then with the real skill installer over a local git repo.
 */
import type { SkillMode } from "@pi-canopy/shared/settings/project-settings";
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { SkillPreview, UpdatePreview } from "@pi-canopy/shared/installs/install";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { createInstallsFeature, type InstallsFeatureOptions } from "../feature";
import { InstallError, type PackageInstaller, type SkillInstaller } from "../installer";
import { readSkillRecord, setPackageRecord } from "../records";
import { createSkillInstaller } from "../skill-installer";

let dir: string;
let server: CanopyServer | undefined;
let token: string;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-installs-route-");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeDir(dir);
});

type SwitchCall = { scope: string; name: string; mode: SkillMode | undefined };

function fakeSkills(overrides: Partial<SkillInstaller> = {}): SkillInstaller & {
  disposed: string[];
} {
  const disposed: string[] = [];
  return {
    disposed,
    async preview({ source, target, previewId, expiresAt }) {
      if (source === "bad")
        throw new InstallError({ code: "bad_request", message: "Unknown source" });
      const preview: SkillPreview = {
        harness: "pi",
        kind: "skill",
        previewId,
        source,
        commit: "c1",
        target:
          target.scope === "global"
            ? { scope: "global" }
            : { scope: "project", projectId: target.projectId ?? "" },
        items: [
          {
            name: "alpha",
            description: "A",
            skillMd: "# alpha",
            files: ["SKILL.md"],
            targetPath: join(target.skillsDir, "alpha"),
            clash: "none",
          },
        ],
        expiresAt,
      };
      return { preview, dispose: async () => void disposed.push(previewId) };
    },
    async install({ picks, target }) {
      return {
        installed: picks.map((pick) => ({
          kind: "skill" as const,
          name: pick.rename ?? pick.name,
          scope: target.scope,
          path: join(target.skillsDir, pick.rename ?? pick.name),
        })),
        toolsNeedRestart: false,
      };
    },
    async checkUpdates() {
      return { updates: [], failed: [] };
    },
    async previewUpdate() {
      throw new InstallError({ code: "not_found", message: "No such skill" });
    },
    async applyUpdate() {
      return { installed: [], toolsNeedRestart: false };
    },
    async uninstall() {
      return { toolsNeedRestart: false };
    },
    ...overrides,
  };
}

async function boot(
  options: Partial<InstallsFeatureOptions> & { skillInstaller: SkillInstaller },
): Promise<{
  switches: SwitchCall[];
  forgotten: string[];
  extensions: Map<string, boolean>;
}> {
  const switches: SwitchCall[] = [];
  const forgotten: string[] = [];
  /** Extension switches by `<scope> <id>`; a cleared key is deleted. */
  const extensions = new Map<string, boolean>();
  const key = (scope: string, id: string) => `${scope} ${id}`;
  const projects = new Map([["p1", join(dir, "project")]]);
  server = await bootTestServer({
    dir,
    features: [
      createInstallsFeature({
        homeDir: join(dir, "home"),
        projectPath: (id) => projects.get(id),
        switches: {
          setSkill: ({ target, name, mode }) =>
            void switches.push({ scope: target.scope, name, mode }),
          setExtension: ({ target, id, enabled }) => {
            if (enabled === undefined) extensions.delete(key(target.scope, id));
            else extensions.set(key(target.scope, id), enabled);
          },
          getExtension: ({ target, id }) => extensions.get(key(target.scope, id)),
        },
        forgetLastSeen: ({ name }) => void forgotten.push(name),
        ...options,
      }),
    ],
  });
  token = (await pair(server)).token;
  return { switches, forgotten, extensions };
}

async function post(path: string, body: unknown): Promise<{ status: number; json: any }> {
  if (server === undefined) throw new Error("no server");
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

let seq = 0;
const rid = () => `r${++seq}`;
const project = { scope: "project", projectId: "p1" } as const;

async function previewSkill(target: unknown = project): Promise<string> {
  const res = await post("/installs/preview", {
    requestId: rid(),
    kind: "skill",
    source: "o/r",
    target,
  });
  expect(res.status).toBe(200);
  return res.json.previewId;
}

describe("install routes", () => {
  it("previews into the project's skills folder and installs switched off (FR-15)", async () => {
    const skills = fakeSkills();
    const { switches } = await boot({ skillInstaller: skills });
    const res = await post("/installs/preview", {
      requestId: rid(),
      kind: "skill",
      source: "o/r",
      target: project,
    });
    expect(res.status).toBe(200);
    expect(res.json.items[0].targetPath).toBe(join(dir, "project", ".pi", "skills", "alpha"));
    const installed = await post("/installs", {
      requestId: rid(),
      previewId: res.json.previewId,
      picks: [{ name: "alpha" }],
    });
    expect(installed.status).toBe(200);
    expect(installed.json).toEqual({
      installed: [
        {
          kind: "skill",
          name: "alpha",
          scope: "project",
          path: join(dir, "project", ".pi", "skills", "alpha"),
        },
      ],
      toolsNeedRestart: false,
    });
    expect(switches).toEqual([{ scope: "project", name: "alpha", mode: "manual" }]);
    expect(skills.disposed).toEqual([res.json.previewId]);
    // The preview is used up.
    const again = await post("/installs", {
      requestId: rid(),
      previewId: res.json.previewId,
      picks: [{ name: "alpha" }],
    });
    expect(again.status).toBe(404);
  });

  it("replays a repeated requestId instead of installing twice", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const previewId = await previewSkill();
    const body = { requestId: "same", previewId, picks: [{ name: "alpha" }] };
    const first = await post("/installs", body);
    const second = await post("/installs", body);
    expect(first.status).toBe(200);
    expect(second).toEqual(first);
  });

  it("keeps replays per route: one requestId on install and uninstall is two requests (F44)", async () => {
    const { forgotten } = await boot({ skillInstaller: fakeSkills() });
    const previewId = await previewSkill();
    const requestId = "shared";
    const installed = await post("/installs", { requestId, previewId, picks: [{ name: "alpha" }] });
    const uninstalled = await post("/installs/uninstall", {
      requestId,
      ref: { kind: "skill", name: "alpha" },
      target: project,
    });
    expect(installed.json.installed).toHaveLength(1);
    expect(uninstalled).toEqual({ status: 200, json: { toolsNeedRestart: false } });
    expect(forgotten).toEqual(["alpha"]);
  });

  it("refuses a global install without globalConfirmed (W4)", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const previewId = await previewSkill({ scope: "global" });
    const refused = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
    });
    expect(refused.status).toBe(400);
    expect(refused.json.error.message).toContain("globalConfirmed");
    const ok = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
      globalConfirmed: true,
    });
    expect(ok.status).toBe(200);
    expect(ok.json.installed[0].path).toBe(join(dir, "home", ".pi", "agent", "skills", "alpha"));
  });

  it("reports an expired preview and disposes it", async () => {
    let now = 1_000;
    const skills = fakeSkills();
    await boot({ skillInstaller: skills, now: () => now });
    const previewId = await previewSkill();
    now += 15 * 60 * 1000;
    const res = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
    });
    expect(res.status).toBe(404);
    expect(res.json.error.message).toContain("expired");
    expect(skills.disposed).toEqual([previewId]);
  });

  it("404s an unknown project and 400s an unknown source", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const unknown = await post("/installs/preview", {
      requestId: rid(),
      kind: "skill",
      source: "o/r",
      target: { scope: "project", projectId: "nope" },
    });
    expect(unknown.status).toBe(404);
    const bad = await post("/installs/preview", {
      requestId: rid(),
      kind: "skill",
      source: "bad",
      target: project,
    });
    expect(bad).toEqual({
      status: 400,
      json: { error: { code: "bad_request", message: "Unknown source" } },
    });
  });

  it("refuses package requests when no package installer is wired", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const res = await post("/installs/preview", {
      requestId: rid(),
      kind: "package",
      source: "npm:x",
      target: project,
    });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe("Package installs are not available");
  });

  it("maps install_failed to 502 with the output tail and clears the switches", async () => {
    const tail = Array.from({ length: 60 }, (_, i) => `line ${i}`);
    const { switches } = await boot({
      skillInstaller: fakeSkills({
        install: async () => {
          throw new InstallError({
            code: "install_failed",
            message: "copy failed",
            outputTail: tail,
          });
        },
      }),
    });
    const previewId = await previewSkill();
    const res = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
    });
    expect(res.status).toBe(502);
    expect(res.json.error.code).toBe("install_failed");
    expect(res.json.error.outputTail).toHaveLength(40);
    expect(res.json.error.outputTail[39]).toBe("line 59");
    expect(switches).toEqual([
      { scope: "project", name: "alpha", mode: "manual" },
      { scope: "project", name: "alpha", mode: undefined },
    ]);
  });

  it("refuses a second install in the same folder while one runs (FR-19)", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    const base = fakeSkills();
    await boot({
      skillInstaller: fakeSkills({
        install: async (input) => {
          await gate;
          return base.install(input);
        },
      }),
    });
    const a = await previewSkill();
    const b = await previewSkill();
    const first = post("/installs", { requestId: rid(), previewId: a, picks: [{ name: "alpha" }] });
    await new Promise((done) => setTimeout(done, 20));
    const second = await post("/installs", {
      requestId: rid(),
      previewId: b,
      picks: [{ name: "alpha" }],
    });
    expect(second.status).toBe(409);
    expect(second.json.error.message).toBe("Another install is running");
    release();
    expect((await first).status).toBe(200);
  });

  it("fails an install past the timeout with install_failed (FR-20)", async () => {
    await boot({
      skillInstaller: fakeSkills({ install: () => new Promise(() => {}) }),
      timeoutMs: 20,
    });
    const previewId = await previewSkill();
    const res = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "alpha" }],
    });
    expect(res.status).toBe(502);
    expect(res.json.error.message).toContain("Timed out");
  });

  it("uninstall clears the switch and the last-seen row (FR-27)", async () => {
    const { switches, forgotten } = await boot({ skillInstaller: fakeSkills() });
    const res = await post("/installs/uninstall", {
      requestId: rid(),
      ref: { kind: "skill", name: "alpha" },
      target: project,
    });
    expect(res).toEqual({ status: 200, json: { toolsNeedRestart: false } });
    expect(switches).toEqual([{ scope: "project", name: "alpha", mode: undefined }]);
    expect(forgotten).toEqual(["alpha"]);
  });

  it("validates bodies with the contract schema", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const res = await post("/installs/preview", {
      requestId: rid(),
      kind: "skill",
      target: project,
    });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe("bad_request");
  });
});

function fakePackages(overrides: Partial<PackageInstaller> = {}): PackageInstaller {
  const unused = () => {
    throw new InstallError({ code: "bad_request", message: "not in this test" });
  };
  return {
    preview: unused,
    install: unused,
    async checkUpdates() {
      return { updates: [], failed: [] };
    },
    async previewUpdate({ ref, previewId, expiresAt }) {
      const preview: UpdatePreview = {
        previewId,
        ref,
        target: project,
        from: "1.0.0",
        to: "1.1.0",
        diff: "",
        expiresAt,
      };
      return { preview, dispose: async () => {} };
    },
    async applyUpdate() {
      return { installed: [], toolsNeedRestart: true };
    },
    async uninstall() {
      return { toolsNeedRestart: true };
    },
    ...overrides,
  };
}

describe("package switches around update and uninstall", () => {
  const pkg = { kind: "package", source: "npm:pi-foo" } as const;
  const oldId = "project package:project:npm:pi-foo@1.0.0";
  const newId = "project package:project:npm:pi-foo@1.1.0";

  async function recordPackage() {
    await setPackageRecord({
      piDir: join(dir, "project", ".pi"),
      key: "npm:pi-foo",
      record: {
        source: "npm:pi-foo@1.0.0",
        version: "1.0.0",
        scriptsAllowed: false,
        installedAt: 1,
      },
    });
  }

  async function applyPackageUpdate() {
    const preview = await post("/installs/update-preview", {
      requestId: rid(),
      ref: pkg,
      target: project,
    });
    expect(preview.status).toBe(200);
    return post("/installs/update", { requestId: rid(), previewId: preview.json.previewId });
  }

  it("moves the switch to the new version's id with its value kept (FR-26)", async () => {
    const { extensions } = await boot({
      skillInstaller: fakeSkills(),
      packageInstaller: fakePackages(),
    });
    extensions.set(oldId, true);
    const res = await applyPackageUpdate();
    expect(res).toEqual({ status: 200, json: { installed: [], toolsNeedRestart: true } });
    expect([...extensions]).toEqual([[newId, true]]);
  });

  it("writes no switch on update when none was set", async () => {
    const { extensions } = await boot({
      skillInstaller: fakeSkills(),
      packageInstaller: fakePackages(),
    });
    expect((await applyPackageUpdate()).status).toBe(200);
    expect(extensions.size).toBe(0);
  });

  it("switches the package off, uninstalls, then clears the key (FR-28)", async () => {
    let seenDuringUninstall: boolean | undefined;
    const { extensions } = await boot({
      skillInstaller: fakeSkills(),
      packageInstaller: fakePackages({
        async uninstall() {
          seenDuringUninstall = extensions.get(oldId);
          return { toolsNeedRestart: true };
        },
      }),
    });
    await recordPackage();
    extensions.set(oldId, true);
    const res = await post("/installs/uninstall", { requestId: rid(), ref: pkg, target: project });
    expect(res).toEqual({ status: 200, json: { toolsNeedRestart: true } });
    expect(seenDuringUninstall).toBe(false);
    expect(extensions.size).toBe(0);
  });

  it("puts the switch back when the uninstall fails", async () => {
    const { extensions } = await boot({
      skillInstaller: fakeSkills(),
      packageInstaller: fakePackages({
        async uninstall() {
          throw new InstallError({ code: "install_failed", message: "npm failed" });
        },
      }),
    });
    await recordPackage();
    extensions.set(oldId, true);
    const res = await post("/installs/uninstall", { requestId: rid(), ref: pkg, target: project });
    expect(res.status).toBe(502);
    expect([...extensions]).toEqual([[oldId, true]]);
  });

  it("answers 400 for package requests when no package installer is wired", async () => {
    await boot({ skillInstaller: fakeSkills() });
    const res = await post("/installs/uninstall", { requestId: rid(), ref: pkg, target: project });
    expect(res.status).toBe(400);
  });
});

/** A local git repo with three skills, served through `file://` so no test touches the network. */
async function skillRepo(): Promise<{ repo: string; commit: () => string }> {
  const repo = join(dir, "repo");
  for (const name of ["alpha", "beta", "gamma"]) {
    await mkdir(join(repo, "skills", name), { recursive: true });
    await writeFile(join(repo, "skills", name, "SKILL.md"), skillMd(name, `# ${name}\n`));
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  const commit = () => {
    git("add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "c");
    return git("rev-parse", "HEAD").trim();
  };
  return { repo, commit };
}

const skillMd = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: The ${name} skill\n---\n${body}`;

describe("install routes with the skill installer", () => {
  async function bootReal() {
    const { repo, commit } = await skillRepo();
    const first = commit();
    const homeDir = join(dir, "home");
    const skillInstaller = createSkillInstaller({
      homeDir,
      stagingRoot: join(dir, "staging"),
      gitUrl: () => pathToFileURL(repo).href,
    });
    const calls = await boot({ skillInstaller, homeDir });
    return { ...calls, repo, commit, first, skillsDir: join(dir, "project", ".pi", "skills") };
  }

  it("previews, installs a subset with a rename, switched off (AC-1 to AC-4)", async () => {
    const { switches, first, skillsDir } = await bootReal();
    const preview = await post("/installs/preview", {
      requestId: rid(),
      kind: "skill",
      source: "owner/repo",
      target: project,
    });
    expect(preview.status).toBe(200);
    expect(preview.json.commit).toBe(first);
    expect(preview.json.items.map((item: { name: string }) => item.name).sort()).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    const installed = await post("/installs", {
      requestId: rid(),
      previewId: preview.json.previewId,
      picks: [{ name: "alpha" }, { name: "beta", rename: "beta-two" }],
    });
    expect(installed.status).toBe(200);
    expect((await readdir(skillsDir)).sort()).toEqual(["alpha", "beta-two"]);
    expect(switches).toEqual([
      { scope: "project", name: "alpha", mode: "manual" },
      { scope: "project", name: "beta-two", mode: "manual" },
    ]);
    // The staging folder is gone once the install used it.
    expect(await readdir(join(dir, "staging"))).toEqual([]);
  });

  it("refuses a name clash in the target with 409 and writes nothing (FR-17, FR-30)", async () => {
    const { skillsDir } = await bootReal();
    await mkdir(join(skillsDir, "alpha"), { recursive: true });
    await writeFile(join(skillsDir, "alpha", "SKILL.md"), skillMd("alpha", "mine\n"));
    const previewId = (
      await post("/installs/preview", {
        requestId: rid(),
        kind: "skill",
        source: "owner/repo",
        target: project,
      })
    ).json.previewId;
    const res = await post("/installs", {
      requestId: rid(),
      previewId,
      picks: [{ name: "gamma" }, { name: "alpha" }],
    });
    expect(res.status).toBe(409);
    expect(await readdir(skillsDir)).toEqual(["alpha"]);
    expect(await readFile(join(skillsDir, "alpha", "SKILL.md"), "utf8")).toContain("mine");
  });

  it("checks, previews and applies an update with the switch kept, then uninstalls (AC-9, AC-12)", async () => {
    const { switches, forgotten, repo, commit, first, skillsDir } = await bootReal();
    const previewId = (
      await post("/installs/preview", {
        requestId: rid(),
        kind: "skill",
        source: "owner/repo/alpha",
        target: project,
      })
    ).json.previewId;
    await post("/installs", { requestId: rid(), previewId, picks: [{ name: "alpha" }] });
    const check = () =>
      post("/installs/check-updates", { requestId: rid(), kind: "skill", target: project });
    expect((await check()).json).toEqual({ updates: [], failed: [] });

    await writeFile(join(repo, "skills", "alpha", "SKILL.md"), skillMd("alpha", "# alpha v2\n"));
    const second = commit();
    expect((await check()).json).toEqual({
      updates: [{ ref: { kind: "skill", name: "alpha" }, current: first, latest: second }],
      failed: [],
    });

    const update = await post("/installs/update-preview", {
      requestId: rid(),
      ref: { kind: "skill", name: "alpha" },
      target: project,
    });
    expect(update.status).toBe(200);
    expect(update.json).toMatchObject({
      from: first,
      to: second,
      ref: { kind: "skill", name: "alpha" },
    });
    expect(update.json.diff).toContain("-# alpha\n");
    expect(update.json.diff).toContain("+# alpha v2\n");

    const switchesBefore = switches.length;
    const applied = await post("/installs/update", {
      requestId: rid(),
      previewId: update.json.previewId,
    });
    expect(applied.status).toBe(200);
    expect(await readFile(join(skillsDir, "alpha", "SKILL.md"), "utf8")).toContain("# alpha v2");
    expect(await readSkillRecord(join(skillsDir, "alpha"))).toMatchObject({ commit: second });
    expect(switches).toHaveLength(switchesBefore);
    expect(await readdir(skillsDir)).toEqual(["alpha"]);
    expect((await check()).json).toEqual({ updates: [], failed: [] });

    const removed = await post("/installs/uninstall", {
      requestId: rid(),
      ref: { kind: "skill", name: "alpha" },
      target: project,
    });
    expect(removed).toEqual({ status: 200, json: { toolsNeedRestart: false } });
    expect(await readdir(skillsDir)).toEqual([]);
    expect(switches.at(-1)).toEqual({ scope: "project", name: "alpha", mode: undefined });
    expect(forgotten).toEqual(["alpha"]);
  });

  it("refuses to update or uninstall a skill canopy did not install (409)", async () => {
    const { skillsDir } = await bootReal();
    await mkdir(join(skillsDir, "mine"), { recursive: true });
    await writeFile(join(skillsDir, "mine", "SKILL.md"), skillMd("mine", "x\n"));
    const ref = { kind: "skill", name: "mine" };
    const uninstall = await post("/installs/uninstall", { requestId: rid(), ref, target: project });
    expect(uninstall.status).toBe(409);
    const update = await post("/installs/update-preview", {
      requestId: rid(),
      ref,
      target: project,
    });
    expect(update.status).toBe(409);
    const missing = await post("/installs/uninstall", {
      requestId: rid(),
      ref: { kind: "skill", name: "nope" },
      target: project,
    });
    expect(missing.status).toBe(404);
    expect(await readdir(skillsDir)).toEqual(["mine"]);
  });

  it("lists a check that cannot reach its repo under failed", async () => {
    const { skillsDir } = await bootReal();
    const previewId = (
      await post("/installs/preview", {
        requestId: rid(),
        kind: "skill",
        source: "owner/repo/gamma",
        target: project,
      })
    ).json.previewId;
    await post("/installs", { requestId: rid(), previewId, picks: [{ name: "gamma" }] });
    await rm(join(dir, "repo"), { recursive: true, force: true });
    const res = await post("/installs/check-updates", {
      requestId: rid(),
      kind: "skill",
      target: project,
    });
    expect(res.json.updates).toEqual([]);
    expect(res.json.failed).toHaveLength(1);
    expect(res.json.failed[0].ref).toEqual({ kind: "skill", name: "gamma" });
    expect(await readdir(skillsDir)).toEqual(["gamma"]);
  });
});
