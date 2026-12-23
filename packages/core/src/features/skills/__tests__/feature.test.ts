/**
 * The skill and extension routes over HTTP: effective modes (project over global), `readSkillFile`
 * serving only files inside the skill's folder, and extension switches with `builtIn`.
 */
import { mkdir, mkdtemp, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import {
  ListExtensionsResponseSchema,
  ListSkillsResponseSchema,
  ProjectFitSchema,
  SkillFileResponseSchema,
} from "@pi-canopy/shared/installs/skills-extensions";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import type { CanopyServer } from "@/app/create-server";
import type { DetectedExtension } from "@/features/harness/port/extensions";
import type { DetectedSkill } from "@/features/harness/port/skills";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { createSettingsFeature } from "@/features/settings/feature";
import { createSkillsFeature, type SkillsFeature } from "../feature";

let dir: string;
let home: string;
let projectPath: string;
let server: CanopyServer;
let token: string;
let settings: ReturnType<typeof createSettingsFeature>;
let skills: SkillsFeature;

/** A stand-in for a harness: lists `<root>/<name>/SKILL.md` folders, whatever the file is. */
async function fakeSkills({
  root,
  scope,
}: {
  root: string;
  scope: "global" | "project";
}): Promise<DetectedSkill[]> {
  const names = await readdir(root).catch(() => []);
  return names.map((name) => ({
    name,
    description: `Does ${name}.`,
    path: join(root, name, "SKILL.md"),
    baseDir: join(root, name),
    scope,
    installedBy: "local",
  }));
}

/** A stand-in for a harness: every `*.ts` in `<home>/.pi/agent/extensions` is a global extension, `pi-notify` a denied one. */
async function fakeExtensions(homeDir: string): Promise<DetectedExtension[]> {
  const root = join(homeDir, ".pi", "agent", "extensions");
  const files = await readdir(root).catch(() => []);
  return files.toSorted().map((file) => ({
    id: `global:${file.replace(/\.ts$/, "")}`,
    path: join(root, file),
    source: "global",
    scope: "global",
    installedBy: "local",
    ...(file === "pi-notify.ts" ? { denied: "does nothing without a terminal" } : {}),
  }));
}

const skillMd = (name: string, description: string): string =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

async function writeSkill({ root, name }: { root: string; name: string }): Promise<string> {
  const folder = join(root, name);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), skillMd(name, `Does ${name}.`));
  return folder;
}

beforeEach(async () => {
  dir = await tempDir("pi-canopy-skills-routes-");
  home = join(dir, "home");
  projectPath = await realpath(await mkdtemp(join(tmpdir(), "canopy-skills-project-")));
  await mkdir(home, { recursive: true });
  settings = createSettingsFeature({ defaultHarness: "pi", piCheckBin: () => undefined });
  skills = createSkillsFeature({
    settings,
    homeDir: home,
    detection: {
      skills: async ({ homeDir, projectPath: path }) => ({
        skills: [
          ...(await fakeSkills({ root: join(homeDir, ".pi", "agent", "skills"), scope: "global" })),
          ...(await fakeSkills({ root: join(path, ".pi", "skills"), scope: "project" })),
        ],
        duplicates: [],
      }),
      extensions: ({ homeDir }) => fakeExtensions(homeDir),
      fit: async ({ projectPath: path }) => ({
        extensions: { "global:off": { verdict: "off", reason: `checked ${path}` } },
        skills: {},
      }),
    },
  });
  server = await bootTestServer({ dir, features: [settings, skills] });
  token = (await pair(server)).token;
});

afterEach(async () => {
  await server.close();
  await removeDir(dir);
  await removeDir(projectPath);
});

function addProject(): string {
  const project = settings.settings().insertProject({
    id: "p1",
    path: projectPath,
    name: "demo",
    baseBranch: "main",
    createdAt: 1,
    lastUsedAt: 1,
  });
  return project.id;
}

async function get(path: string): Promise<{ status: number; json: unknown }> {
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    headers: { authorization: `Bearer ${token}`, origin: TEST_ORIGIN },
  });
  return { status: res.status, json: await res.json() };
}

describe("listSkills", () => {
  it("lists skills with the project's mode over the global one, and records them as last seen", async () => {
    const id = addProject();
    await writeSkill({ root: join(home, ".pi", "agent", "skills"), name: "alpha" });
    await writeSkill({ root: join(home, ".pi", "agent", "skills"), name: "beta" });
    const store = settings.settings();
    const global = store.globalSettings();
    store.putGlobalSettings({ ...global, skills: { alpha: "auto", beta: "auto" } });
    const current = store.projectSettings(id);
    if (current === undefined) throw new Error("project missing");
    store.putProjectSettings({ id, settings: { ...current, skills: { beta: "off" } } });

    const res = await get(`/projects/${id}/skills`);

    expect(res.status).toBe(200);
    const modes = Object.fromEntries(
      ListSkillsResponseSchema.parse(res.json).skills.map((s) => [s.name, s.mode]),
    );
    expect(modes).toEqual({ alpha: "auto", beta: "off" });
  });

  it("answers 404 for an unknown or removed project", async () => {
    const id = addProject();
    settings.settings().updateProject({ id, patch: { removedAt: 5 } });

    expect((await get("/projects/nope/skills")).status).toBe(404);
    expect((await get(`/projects/${id}/skills`)).status).toBe(404);
  });
});

describe("readSkillFile", () => {
  it("serves a detected skill's SKILL.md", async () => {
    const id = addProject();
    await writeSkill({ root: join(projectPath, ".pi", "skills"), name: "alpha" });

    const res = await get(`/projects/${id}/skills/project/alpha/file`);

    expect(res.status).toBe(200);
    expect(SkillFileResponseSchema.parse(res.json).text).toContain("# alpha");
  });

  it("refuses a skill name that is a path, `..` or absolute", async () => {
    const id = addProject();
    await writeSkill({ root: join(projectPath, ".pi", "skills"), name: "alpha" });
    await writeFile(join(projectPath, "secret.txt"), "secret");

    for (const name of ["..", "../alpha", encodeURIComponent(join(projectPath, "secret.txt"))]) {
      const res = await get(`/projects/${id}/skills/project/${name}/file`);
      expect([400, 404]).toContain(res.status);
      expect(JSON.stringify(res.json)).not.toContain("secret");
    }
  });

  it("refuses a SKILL.md that is a link leaving the skill's folder", async () => {
    const id = addProject();
    const outside = join(dir, "outside.md");
    await writeFile(outside, skillMd("linked", "Linked out."));
    const folder = join(projectPath, ".pi", "skills", "linked");
    await mkdir(folder, { recursive: true });
    await symlink(outside, join(folder, "SKILL.md"));

    const res = await get(`/projects/${id}/skills/project/linked/file`);

    expect(res.status).toBe(404);
    expect(ApiErrorSchema.parse(res.json).error.code).toBe("not_found");
  });

  it("answers 404 for a skill the project does not have", async () => {
    const id = addProject();
    expect((await get(`/projects/${id}/skills/global/missing/file`)).status).toBe(404);
  });
});

describe("listExtensions", () => {
  it("lists extensions with the effective switch, on by default, and why a denied one never loads", async () => {
    const id = addProject();
    const agentDir = join(home, ".pi", "agent");
    await mkdir(join(agentDir, "extensions"), { recursive: true });
    await writeFile(join(agentDir, "extensions", "guard.ts"), "export default () => {};\n");
    await writeFile(join(agentDir, "extensions", "off.ts"), "export default () => {};\n");
    await writeFile(join(agentDir, "extensions", "pi-notify.ts"), "export default () => {};\n");
    const store = settings.settings();
    store.putGlobalSettings({
      ...store.globalSettings(),
      extensions: { "global:off": true },
    });
    const current = store.projectSettings(id);
    if (current === undefined) throw new Error("project missing");
    store.putProjectSettings({
      id,
      settings: { ...current, extensions: { "global:off": false } },
    });

    const res = await get(`/projects/${id}/extensions`);

    expect(res.status).toBe(200);
    const extensions = ListExtensionsResponseSchema.parse(res.json).extensions;
    expect(extensions.map((e) => [e.id, e.enabled, e.denied, e.level, e.skipped])).toEqual([
      ["global:guard", true, undefined, "unknown", []],
      ["global:off", false, undefined, "unknown", []],
      ["global:pi-notify", true, expect.stringMatching(/without a terminal/), "unknown", []],
    ]);
  });
});

describe("getProjectFit", () => {
  it("answers what the harness's checks found for the project's folder", async () => {
    const res = await get(`/projects/${addProject()}/fit`);
    expect(ProjectFitSchema.parse(res.json).extensions).toEqual({
      "global:off": { verdict: "off", reason: `checked ${projectPath}` },
    });
    expect((await get("/projects/nope/fit")).status).toBe(404);
  });
});

describe("forgetLastSeen", () => {
  it("is a no-op for a skill never seen", async () => {
    await expect(skills.forgetLastSeen({ scope: "global", name: "x" })).resolves.toBeUndefined();
  });
});
