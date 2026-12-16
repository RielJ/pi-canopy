import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { applySwitches, skillViews } from "@/features/skills/catalog";
import { type DetectedSkill, detectProjectSkills, detectSkills, skillDirs } from "../detect-skills";
import { writeSkill } from "@/features/skills/testing/skill-files";

let home: string;
let project: string;

beforeEach(async () => {
  home = await tempDir("pi-canopy-skills-home-");
  project = await tempDir("pi-canopy-skills-project-");
});

afterEach(async () => {
  await removeDir(home);
  await removeDir(project);
});

const piGlobal = () => join(home, ".pi", "agent", "skills");
const agentsGlobal = () => join(home, ".agents", "skills");
const agentsProject = () => join(project, ".agents", "skills");
const piProject = () => join(project, ".pi", "skills");

function detect() {
  return detectSkills(skillDirs({ homeDir: home, projectPath: project }));
}

function summary(skills: readonly DetectedSkill[]) {
  return skills.map((skill) => ({ name: skill.name, scope: skill.scope, path: skill.path }));
}

describe("skillDirs", () => {
  it("lists the four FR-S1 directories in scan order", () => {
    expect(skillDirs({ homeDir: "/h", projectPath: "/p" })).toEqual({
      global: ["/h/.pi/agent/skills", "/h/.agents/skills"],
      project: ["/p/.agents/skills", "/p/.pi/skills"],
    });
    expect(skillDirs({ homeDir: "/h" }).project).toEqual([]);
  });
});

describe("detectSkills (FR-S1)", () => {
  it("finds skills in all four directories with name, description and absolute path", async () => {
    const a = await writeSkill({ dir: piGlobal(), folder: "a", description: "A skill" });
    const b = await writeSkill({ dir: agentsGlobal(), folder: "b", description: "B skill" });
    const c = await writeSkill({ dir: agentsProject(), folder: "c", description: "C skill" });
    const d = await writeSkill({ dir: piProject(), folder: "d", description: "D skill" });

    const { skills, duplicates } = detect();

    expect(summary(skills)).toEqual([
      { name: "a", scope: "global", path: a },
      { name: "b", scope: "global", path: b },
      { name: "c", scope: "project", path: c },
      { name: "d", scope: "project", path: d },
    ]);
    expect(skills.map((skill) => skill.description)).toEqual([
      "A skill",
      "B skill",
      "C skill",
      "D skill",
    ]);
    expect(skills[0]?.baseDir).toBe(join(piGlobal(), "a"));
    expect(duplicates).toEqual([]);
  });

  it("lets a project skill shadow a global one with the same name", async () => {
    await writeSkill({ dir: piGlobal(), folder: "tdd", description: "global tdd" });
    const local = await writeSkill({ dir: piProject(), folder: "tdd", description: "project tdd" });

    const { skills, duplicates } = detect();

    expect(summary(skills)).toEqual([{ name: "tdd", scope: "project", path: local }]);
    expect(skills[0]?.description).toBe("project tdd");
    expect(duplicates).toEqual([]);
  });

  it("keeps the first of two same-name skills in one scope and reports the rest", async () => {
    const first = await writeSkill({ dir: piGlobal(), folder: "x", description: "first" });
    const second = await writeSkill({ dir: agentsGlobal(), folder: "x", description: "second" });
    const pFirst = await writeSkill({ dir: agentsProject(), folder: "y", description: "p1" });
    const pSecond = await writeSkill({
      dir: piProject(),
      folder: "other-folder",
      name: "y",
      description: "p2",
    });

    const { skills, duplicates } = detect();

    expect(summary(skills)).toEqual([
      { name: "x", scope: "global", path: first },
      { name: "y", scope: "project", path: pFirst },
    ]);
    expect(duplicates).toEqual([
      { name: "x", path: second, scope: "global", keptPath: first },
      { name: "y", path: pSecond, scope: "project", keptPath: pFirst },
    ]);
  });

  it("skips a SKILL.md without a description in its frontmatter", async () => {
    await writeSkill({ dir: piGlobal(), folder: "no-desc", name: "no-desc" });
    await writeSkill({ dir: piGlobal(), folder: "ok", description: "fine" });

    expect(detect().skills.map((skill) => skill.name)).toEqual(["ok"]);
  });

  it("counts the same file reached through a symlink once", async () => {
    await writeSkill({ dir: piGlobal(), folder: "shared", description: "shared" });
    await mkdir(join(home, ".agents"), { recursive: true });
    await symlink(piGlobal(), agentsGlobal());

    const { skills, duplicates } = detect();

    expect(skills.map((skill) => skill.name)).toEqual(["shared"]);
    expect(duplicates).toEqual([]);
  });

  it("returns nothing for directories that do not exist", () => {
    expect(detect()).toEqual({ skills: [], duplicates: [] });
  });
});

describe("switches and missing skills (FR-S2, FR-S7)", () => {
  it("defaults to on, applies a switch, and shows a removed skill as missing", async () => {
    const gone = await writeSkill({ dir: piGlobal(), folder: "gone", description: "Gone soon" });
    await writeSkill({ dir: piGlobal(), folder: "kept", description: "Kept" });
    const switches = { skills: { gone: "auto", kept: "off", "never-seen": "auto" } } as const;

    const first = detect();
    const lastSeen = new Map(first.skills.map((skill) => [skill.name, skill]));
    const catalog = applySwitches(first, switches);
    expect(catalog.skills.map((skill) => [skill.name, skill.mode, skill.enabled])).toEqual([
      ["gone", "auto", true],
      ["kept", "off", false],
    ]);

    await rm(join(piGlobal(), "gone"), { recursive: true });
    const after = applySwitches(detect(), switches);

    expect(skillViews({ catalog: after, switches, lastSeen })).toEqual([
      {
        name: "kept",
        description: "Kept",
        path: join(piGlobal(), "kept", "SKILL.md"),
        scope: "global",
        mode: "off",
        missing: false,
        installedBy: "local",
      },
      {
        name: "gone",
        description: "Gone soon",
        path: gone,
        scope: "global",
        mode: "auto",
        missing: true,
        installedBy: "local",
      },
    ]);
  });

  it("makes a skill with no mode manual: it can load, but is not auto", async () => {
    await writeSkill({ dir: piGlobal(), folder: "fresh", description: "New" });
    const catalog = applySwitches(detect(), { skills: {} });
    expect(catalog.skills.map((s) => [s.mode, s.enabled])).toEqual([["manual", true]]);
  });
});

/** An npm package installed by pi under `piDir`, bundling one skill in its `skills/` folder. */
async function writePackage(piDir: string, name: string, skill: string): Promise<string> {
  const root = join(piDir, "npm", "node_modules", name);
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
  return writeSkill({ dir: join(root, "skills"), folder: skill, description: `${skill} skill` });
}

describe("package skills and install badges (install FR-16, FR-24, FR-34)", () => {
  const projectPi = () => join(project, ".pi");
  const agentDir = () => join(home, ".pi", "agent");

  it("lists a package's skill tagged with its package, manual until set to Auto (AC-7)", async () => {
    const globalSkill = await writePackage(agentDir(), "pi-tools", "lint-fix");
    const projectSkill = await writePackage(projectPi(), "pi-team", "team-style");
    await writeFile(
      join(agentDir(), "settings.json"),
      JSON.stringify({ packages: ["npm:pi-tools"] }),
    );
    const projectSettings = JSON.stringify({ packages: ["npm:pi-team"] });
    await writeFile(join(projectPi(), "settings.json"), projectSettings);
    await writeFile(
      join(projectPi(), "canopy-installs.json"),
      JSON.stringify({
        version: 1,
        packages: {
          "npm:pi-team": {
            source: "npm:pi-team",
            version: "1.0.0",
            scriptsAllowed: false,
            installedAt: 1,
          },
        },
      }),
    );

    const detection = await detectProjectSkills({ homeDir: home, projectPath: project });
    const catalog = applySwitches(detection, { skills: {} });

    expect(skillViews({ catalog, switches: { skills: {} }, lastSeen: new Map() })).toEqual([
      {
        name: "lint-fix",
        description: "lint-fix skill",
        path: globalSkill,
        scope: "global",
        mode: "manual",
        missing: false,
        installedBy: "local",
        fromPackage: "npm:pi-tools",
      },
      {
        name: "team-style",
        description: "team-style skill",
        path: projectSkill,
        scope: "project",
        mode: "manual",
        missing: false,
        installedBy: "canopy",
        fromPackage: "npm:pi-team",
      },
    ]);
    const on = applySwitches(detection, { skills: { "lint-fix": "auto" } });
    expect(on.skills.map((skill) => [skill.name, skill.mode])).toEqual([
      ["lint-fix", "auto"],
      ["team-style", "manual"],
    ]);
    // Detection never writes pi's settings.
    expect(await readFile(join(projectPi(), "settings.json"), "utf8")).toBe(projectSettings);
  });

  it("lets a folder skill win over a package skill with the same name", async () => {
    const pkgSkill = await writePackage(agentDir(), "pi-tools", "tdd");
    await writeFile(
      join(agentDir(), "settings.json"),
      JSON.stringify({ packages: ["npm:pi-tools"] }),
    );
    const folder = await writeSkill({ dir: piGlobal(), folder: "tdd", description: "mine" });

    const { skills, duplicates } = await detectProjectSkills({
      homeDir: home,
      projectPath: project,
    });

    expect(summary(skills)).toEqual([{ name: "tdd", scope: "global", path: folder }]);
    expect(skills[0]?.fromPackage).toBeUndefined();
    expect(duplicates).toEqual([
      { name: "tdd", path: pkgSkill, scope: "global", keptPath: folder },
    ]);
  });

  it("marks a hand-written skill Local and a recorded one canopy's (AC-8)", async () => {
    await writeSkill({ dir: piProject(), folder: "mine", description: "hand-written" });
    await writeSkill({ dir: piProject(), folder: "fetched", description: "installed" });
    await writeFile(
      join(piProject(), "fetched", ".canopy-install.json"),
      JSON.stringify({
        version: 1,
        source: "owner/repo",
        skill: "fetched",
        commit: "abc123",
        scope: "project",
        installedAt: 1,
      }),
    );
    await writeSkill({ dir: piProject(), folder: "bad-record", description: "broken record" });
    await writeFile(join(piProject(), "bad-record", ".canopy-install.json"), "{ nope");

    const { skills } = await detectProjectSkills({ homeDir: home, projectPath: project });

    expect(Object.fromEntries(skills.map((skill) => [skill.name, skill.installedBy]))).toEqual({
      mine: "local",
      fetched: "canopy",
      "bad-record": "local",
    });
    // Folder skills keep the on-by-default switch, whoever installed them.
    const catalog = applySwitches({ skills, duplicates: [] }, { skills: {} });
    expect(catalog.skills.every((skill) => skill.enabled)).toBe(true);
  });
});
