/**
 * Skill detection (loop factory FR-S1) with pi's own loader, `loadSkillsFromDir` from
 * `@earendil-works/pi-coding-agent` 1.6.0 (`dist/core/skills.js:121`).
 *
 * pi's `loadSkills` merges every directory first-wins and reads only `~/.pi/agent/skills` and
 * `<cwd>/.pi/skills` by default, so it cannot express "a project skill shadows a global one". This
 * module calls `loadSkillsFromDir` once per directory and merges by scope instead:
 *
 * 1. Global: `~/.pi/agent/skills`, then `~/.agents/skills`.
 * 2. Project: `<project>/.agents/skills`, then `<project>/.pi/skills`.
 *
 * Within a scope the first skill with a name wins and the rest are reported as duplicates. A
 * project skill replaces a global one with the same name. The same file reached twice (a symlink)
 * counts once, as in pi's `loadSkills`. Discovery inside a directory is pi's: a folder with a
 * `SKILL.md` is a skill root; files without a `description` in their frontmatter are skipped.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadSkillsFromDir, type Skill } from "@earendil-works/pi-coding-agent";
import type { DuplicateSkill, SkillScope } from "@pi-canopy/shared/skills/skill-view";

/** One detected skill: pi's `Skill` plus the canopy scope. */
export type DetectedSkill = {
  readonly name: string;
  readonly description: string;
  /** Absolute path of the `SKILL.md`. */
  readonly path: string;
  /** The skill's folder; relative references in it resolve here. */
  readonly baseDir: string;
  readonly scope: SkillScope;
  /** pi's object, for `formatSkillsForPrompt`. */
  readonly skill: Skill;
};

export type Detection = {
  /** Global skills first (scan order), then project skills; a shadowed global one is left out. */
  readonly skills: readonly DetectedSkill[];
  readonly duplicates: readonly DuplicateSkill[];
};

export type SkillDirs = {
  readonly global: readonly string[];
  readonly project: readonly string[];
};

/** The four directories of FR-S1, in scan order. No project path: global ones only. */
export function skillDirs({
  homeDir = homedir(),
  projectPath,
}: {
  homeDir?: string | undefined;
  projectPath?: string | undefined;
}): SkillDirs {
  return {
    global: [join(homeDir, ".pi", "agent", "skills"), join(homeDir, ".agents", "skills")],
    project:
      projectPath === undefined
        ? []
        : [join(projectPath, ".agents", "skills"), join(projectPath, ".pi", "skills")],
  };
}

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function scanScope(
  dirs: readonly string[],
  scope: SkillScope,
  seenFiles: Set<string>,
): { skills: Map<string, DetectedSkill>; duplicates: DuplicateSkill[] } {
  const skills = new Map<string, DetectedSkill>();
  const duplicates: DuplicateSkill[] = [];
  for (const dir of dirs) {
    for (const skill of loadSkillsFromDir({ dir, source: scope }).skills) {
      const file = realPath(skill.filePath);
      if (seenFiles.has(file)) continue;
      seenFiles.add(file);
      const kept = skills.get(skill.name);
      if (kept !== undefined) {
        duplicates.push({ name: skill.name, path: skill.filePath, scope, keptPath: kept.path });
        continue;
      }
      skills.set(skill.name, {
        name: skill.name,
        description: skill.description,
        path: skill.filePath,
        baseDir: skill.baseDir,
        scope,
        skill,
      });
    }
  }
  return { skills, duplicates };
}

/** Scan `dirs` now. Reads the disk on every call; callers snapshot the result. */
export function detectSkills(dirs: SkillDirs): Detection {
  const seenFiles = new Set<string>();
  const global = scanScope(dirs.global, "global", seenFiles);
  const project = scanScope(dirs.project, "project", seenFiles);
  const skills = [
    ...[...global.skills.values()].filter((skill) => !project.skills.has(skill.name)),
    ...project.skills.values(),
  ];
  return { skills, duplicates: [...global.duplicates, ...project.duplicates] };
}
