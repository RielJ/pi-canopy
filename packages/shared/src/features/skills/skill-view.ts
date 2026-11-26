import { z } from "zod";
import { AbsolutePathSchema } from "../projects/project";
import { SkillNameSchema } from "../threads/picks";
import { InstalledBySchema } from "../installs/install";
import { SkillModeSchema } from "../projects/settings";

/** Where a skill was found (loop factory FR-S1). A project skill shadows a global one by name. */
export const SkillScopeSchema = z.enum(["global", "project"]);
export type SkillScope = z.infer<typeof SkillScopeSchema>;

/**
 * One skill as Settings and the `/` picker show it (FR-S1, FR-S2, FR-S6, FR-S7).
 * - `path`: absolute path of the `SKILL.md`.
 * - `mode`: the effective mode for the project (`skillMode`): off, manual or auto.
 * - `missing`: the skill is gone from disk but a switch or a thread still names it.
 * - `installedBy`: `canopy` when pi-canopy installed it (or the package that bundles it), so it has
 *   Update and Uninstall; `local` otherwise (install spec FR-24, FR-33).
 * - `fromPackage`: the pi package source that bundles this skill (FR-16, FR-34), absent for a
 *   skill in a skills folder.
 */
export const SkillViewSchema = z.object({
  name: SkillNameSchema,
  description: z.string(),
  path: AbsolutePathSchema,
  scope: SkillScopeSchema,
  mode: SkillModeSchema,
  missing: z.boolean(),
  installedBy: InstalledBySchema,
  fromPackage: z.string().min(1).optional(),
});
export type SkillView = z.infer<typeof SkillViewSchema>;

/** A second skill with the same name in one scope: ignored, reported in Settings (FR-S1). */
export const DuplicateSkillSchema = z.object({
  name: SkillNameSchema,
  path: AbsolutePathSchema,
  scope: SkillScopeSchema,
  /** The `SKILL.md` that won. */
  keptPath: AbsolutePathSchema,
});
export type DuplicateSkill = z.infer<typeof DuplicateSkillSchema>;
