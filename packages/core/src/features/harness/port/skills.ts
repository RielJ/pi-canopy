/**
 * What the skills feature reads from a harness's skill detection. A harness adapter's own type
 * extends {@link DetectedSkill} with whatever its loader needs (pi adds its `Skill`); the feature
 * sees only these fields.
 */
import type { InstalledBy } from "@pi-canopy/shared/installs/install";
import type { DuplicateSkill, SkillScope } from "@pi-canopy/shared/installs/skills-extensions";

/** One skill a harness found on disk. */
export type DetectedSkill = {
  readonly name: string;
  readonly description: string;
  /** Absolute path of the `SKILL.md`. */
  readonly path: string;
  /** The skill's folder; relative references in it resolve here. */
  readonly baseDir: string;
  readonly scope: SkillScope;
  /** `canopy` when its folder has a valid install record or its package has one. */
  readonly installedBy: InstalledBy;
  /** The source of the package that bundles it; absent for a skill in a skills folder. */
  readonly fromPackage?: string;
};

export type Detection = {
  /** Global skills first (scan order), then project skills; a shadowed global one is left out. */
  readonly skills: readonly DetectedSkill[];
  readonly duplicates: readonly DuplicateSkill[];
};
