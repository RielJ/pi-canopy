import { z } from "zod";
import { AbsolutePathSchema } from "../projects/project";
import { SkillNameSchema } from "../threads/picks";

/** Where a skill was found (loop factory FR-S1). A project skill shadows a global one by name. */
export const SkillScopeSchema = z.enum(["global", "project"]);
export type SkillScope = z.infer<typeof SkillScopeSchema>;

/**
 * One skill as Settings and the `/` picker show it (FR-S1, FR-S2, FR-S6, FR-S7).
 * - `path`: absolute path of the `SKILL.md`.
 * - `enabled`: the effective switch for the project (`isSkillEnabled`).
 * - `missing`: the skill is gone from disk but a switch or a thread still names it.
 */
export const SkillViewSchema = z.object({
  name: SkillNameSchema,
  description: z.string(),
  path: AbsolutePathSchema,
  scope: SkillScopeSchema,
  enabled: z.boolean(),
  missing: z.boolean(),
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
