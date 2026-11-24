import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { applySwitches, skillViews } from "./catalog";
import { type DetectedSkill, detectSkills, skillDirs } from "./detect";
import { writeSkill } from "./testing/skill-files";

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
    const switches = { skills: { gone: true, kept: false, "never-seen": true } };

    const first = detect();
    const lastSeen = new Map(first.skills.map((skill) => [skill.name, skill]));
    const catalog = applySwitches(first, switches);
    expect(catalog.skills.map((skill) => [skill.name, skill.enabled])).toEqual([
      ["gone", true],
      ["kept", false],
    ]);

    await rm(join(piGlobal(), "gone"), { recursive: true });
    const after = applySwitches(detect(), switches);

    expect(skillViews({ catalog: after, switches, lastSeen })).toEqual([
      {
        name: "kept",
        description: "Kept",
        path: join(piGlobal(), "kept", "SKILL.md"),
        scope: "global",
        enabled: false,
        missing: false,
        installedBy: "local",
      },
      {
        name: "gone",
        description: "Gone soon",
        path: gone,
        scope: "global",
        enabled: true,
        missing: true,
        installedBy: "local",
      },
    ]);
  });

  it("turns on a skill with no switch", async () => {
    await writeSkill({ dir: piGlobal(), folder: "fresh", description: "New" });
    const catalog = applySwitches(detect(), { skills: {} });
    expect(catalog.skills[0]?.enabled).toBe(true);
  });
});
