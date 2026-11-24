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
 *
 * Skills bundled in a pi package (install FR-16, FR-34) join their scope after the four folders,
 * so a folder skill wins over a package skill with the same name. They carry `fromPackage`.
 */
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadSkills, loadSkillsFromDir, type Skill } from "@earendil-works/pi-coding-agent";
import type { InstalledBy } from "@pi-canopy/shared/installs/install";
import type { DuplicateSkill, SkillScope } from "@pi-canopy/shared/skills/skill-view";
import { listPackageSkills, type PackageSkillPath } from "@/features/extensions/packages";
import { readSkillRecord } from "@/features/installs/records";

/** One detected skill: pi's `Skill` plus the canopy scope. */
export type DetectedSkill = {
  readonly name: string;
  readonly description: string;
  /** Absolute path of the `SKILL.md`. */
  readonly path: string;
  /** The skill's folder; relative references in it resolve here. */
  readonly baseDir: string;
  readonly scope: SkillScope;
  /** `canopy` when its folder has a valid `.canopy-install.json` or its package has a record. */
  readonly installedBy: InstalledBy;
  /** The source of the pi package that bundles it; absent for a skill in a skills folder. */
  readonly fromPackage?: string;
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

/** One place skills are loaded from, in scan order. */
type SkillOrigin =
  | { readonly kind: "dir"; readonly dir: string }
  | { readonly kind: "package"; readonly pkg: PackageSkillPath };

function loadOrigin(origin: SkillOrigin, scope: SkillScope): readonly Skill[] {
  if (origin.kind === "dir") return loadSkillsFromDir({ dir: origin.dir, source: scope }).skills;
  // `loadSkills` takes a folder or a single `.md` file; with no defaults it reads only that path.
  const { path } = origin.pkg;
  return loadSkills({ cwd: path, agentDir: path, skillPaths: [path], includeDefaults: false })
    .skills;
}

function scanScope(
  origins: readonly SkillOrigin[],
  scope: SkillScope,
  seenFiles: Set<string>,
): { skills: Map<string, DetectedSkill>; duplicates: DuplicateSkill[] } {
  const skills = new Map<string, DetectedSkill>();
  const duplicates: DuplicateSkill[] = [];
  for (const origin of origins) {
    for (const skill of loadOrigin(origin, scope)) {
      const file = realPath(skill.filePath);
      if (seenFiles.has(file)) continue;
      seenFiles.add(file);
      const kept = skills.get(skill.name);
      if (kept !== undefined) {
        duplicates.push({ name: skill.name, path: skill.filePath, scope, keptPath: kept.path });
        continue;
      }
      const base = {
        name: skill.name,
        description: skill.description,
        path: skill.filePath,
        baseDir: skill.baseDir,
        scope,
        skill,
      };
      skills.set(
        skill.name,
        origin.kind === "dir"
          ? { ...base, installedBy: "local" }
          : { ...base, installedBy: origin.pkg.installedBy, fromPackage: origin.pkg.source },
      );
    }
  }
  return { skills, duplicates };
}

function originsOf(
  dirs: readonly string[],
  packages: readonly PackageSkillPath[],
  scope: SkillScope,
): SkillOrigin[] {
  return [
    ...dirs.map((dir): SkillOrigin => ({ kind: "dir", dir })),
    ...packages
      .filter((pkg) => pkg.scope === scope)
      .map((pkg): SkillOrigin => ({ kind: "package", pkg })),
  ];
}

/**
 * Scan `dirs` and the package skill paths now. Reads the disk on every call; callers snapshot the
 * result. Folder skills come back `installedBy: "local"`; {@link detectProjectSkills} reads their
 * install records.
 */
export function detectSkills(
  dirs: SkillDirs,
  packages: readonly PackageSkillPath[] = [],
): Detection {
  const seenFiles = new Set<string>();
  const global = scanScope(originsOf(dirs.global, packages, "global"), "global", seenFiles);
  const project = scanScope(originsOf(dirs.project, packages, "project"), "project", seenFiles);
  const skills = [
    ...[...global.skills.values()].filter((skill) => !project.skills.has(skill.name)),
    ...project.skills.values(),
  ];
  return { skills, duplicates: [...global.duplicates, ...project.duplicates] };
}

async function withRecord(skill: DetectedSkill): Promise<DetectedSkill> {
  if (skill.fromPackage !== undefined) return skill;
  const record = await readSkillRecord(skill.baseDir);
  return record === undefined ? skill : { ...skill, installedBy: "canopy" };
}

/**
 * Everything a project's Skills list shows: the four folders, the skills of the user's and the
 * project's pi packages, and whether pi-canopy installed each one (install FR-24, FR-34).
 */
export async function detectProjectSkills({
  homeDir = homedir(),
  projectPath,
}: {
  homeDir?: string | undefined;
  projectPath?: string | undefined;
}): Promise<Detection> {
  const packages = await listPackageSkills({ homeDir, projectPath });
  const detection = detectSkills(skillDirs({ homeDir, projectPath }), packages);
  return { ...detection, skills: await Promise.all(detection.skills.map(withRecord)) };
}
