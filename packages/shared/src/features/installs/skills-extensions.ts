import { z } from "zod";
import { ExtensionIdSchema, SkillNameSchema } from "../plans/branch-fields";
import { AbsolutePathSchema } from "../projects/project";
import { SkillModeSchema } from "../settings/project-settings";
import { ProjectParamsSchema } from "../route";
import { InstallScopeSchema, InstalledBySchema } from "./install";

/** Where a skill was found. A project skill shadows a global one by name. */
export const SkillScopeSchema = z.enum(["global", "project"]);
export type SkillScope = z.infer<typeof SkillScopeSchema>;

/**
 * One skill as Settings and the `/` picker show it.
 * - `path`: absolute path of the `SKILL.md`.
 * - `mode`: the effective mode for the project: off, manual or auto.
 * - `missing`: the skill is gone from disk but a switch or a thread still names it.
 * - `installedBy`: `canopy` when pi-canopy installed it (or the package that bundles it), so it has
 *   Update and Uninstall; `local` otherwise.
 * - `fromPackage`: the package source that bundles this skill, absent for a skill in a skills
 *   folder.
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

/** A second skill with the same name in one scope: ignored, reported in Settings. */
export const DuplicateSkillSchema = z.object({
  name: SkillNameSchema,
  path: AbsolutePathSchema,
  scope: SkillScopeSchema,
  /** The `SKILL.md` that won. */
  keptPath: AbsolutePathSchema,
});
export type DuplicateSkill = z.infer<typeof DuplicateSkillSchema>;

/**
 * `GET /projects/:id/skills`: every detected skill, project skills shadowing global ones by name.
 * `mode` is the effective switch for the project.
 */
export const ListSkillsResponseSchema = z.object({
  skills: z.array(SkillViewSchema),
  duplicates: z.array(DuplicateSkillSchema),
});
export type ListSkillsResponse = z.infer<typeof ListSkillsResponseSchema>;

/**
 * `GET /projects/:id/skills/:scope/:name/file`: one detected skill's whole `SKILL.md`, for the
 * Settings preview. The server finds the file by detection, so the client never sends a path;
 * `scope` picks between a global and a project skill with the same name. 404 when the project has
 * no such skill or its file is gone.
 */
export const SkillFileParamsSchema = ProjectParamsSchema.extend({
  scope: SkillScopeSchema,
  name: SkillNameSchema,
});
export type SkillFileParams = z.infer<typeof SkillFileParamsSchema>;
export const SkillFileResponseSchema = z.object({ text: z.string() });
export type SkillFileResponse = z.infer<typeof SkillFileResponseSchema>;

/** Where an extension was detected: the global folder, the project's, or an installed package. */
export const ExtensionSourceSchema = z.enum(["global", "project", "package"]);
export type ExtensionSource = z.infer<typeof ExtensionSourceSchema>;

/**
 * Support level from the recording run. `unknown` until the extension is first enabled, and again
 * after its file changes.
 */
export const ExtensionLevelSchema = z.enum(["unknown", "supported", "partial", "unsupported"]);
export type ExtensionLevel = z.infer<typeof ExtensionLevelSchema>;

/**
 * One extension as Settings shows it.
 * - `enabled`: the effective switch for the project.
 * - `skipped`: the skipped API calls the recorder saw, such as `registerCommand`.
 * - `toolsNeedRestart`: `true` when the extension is enabled and registers tools the server did not
 *   load at start. Its hooks and prompt section run; its tools need a server restart. Absent
 *   otherwise.
 * - `scope`: which settings own it.
 * - `installedBy`: `canopy` when pi-canopy installed the package; `local` otherwise.
 * - `denied`: why it never loads in a thread, whatever its switch says: it is on the deny list.
 *   Absent for every other extension.
 * - `builtIn`: what pi-canopy runs in the place of a denied extension. Absent when nothing does.
 * - `agentsWithout`: why agents run without it although the session itself can load it: agents share
 *   a process. Absent when they get it too, and for a denied extension.
 */
export const ExtensionViewSchema = z.object({
  id: ExtensionIdSchema,
  path: AbsolutePathSchema,
  source: ExtensionSourceSchema,
  scope: InstallScopeSchema,
  installedBy: InstalledBySchema,
  enabled: z.boolean(),
  level: ExtensionLevelSchema,
  skipped: z.array(z.string()),
  toolsNeedRestart: z.literal(true).optional(),
  denied: z.string().min(1).optional(),
  builtIn: z.string().optional(),
  agentsWithout: z.string().min(1).optional(),
});
export type ExtensionView = z.infer<typeof ExtensionViewSchema>;

/** `GET /projects/:id/extensions`: every detected extension, by id. Detection runs no code. */
export const ListExtensionsResponseSchema = z.object({ extensions: z.array(ExtensionViewSchema) });
export type ListExtensionsResponse = z.infer<typeof ListExtensionsResponseSchema>;

/**
 * What the checks found about one extension or skill (sessions spec EX-3, EX-4).
 * - `off`: not useful in canopy, so canopy suggests switching it off.
 * - `unsure`: the checks could not decide, so it stays on.
 */
export const FitSchema = z.object({
  verdict: z.enum(["off", "unsure"]),
  /** One line for the user. */
  reason: z.string().min(1),
});
export type Fit = z.infer<typeof FitSchema>;

/**
 * `GET /projects/:id/fit`: what does not clearly fit canopy; everything else is left out. The checks
 * read files only and change no switch.
 */
export const ProjectFitSchema = z.object({
  /** By extension id. */
  extensions: z.record(ExtensionIdSchema, FitSchema),
  /** By the path of the `SKILL.md`. */
  skills: z.record(AbsolutePathSchema, FitSchema),
});
export type ProjectFit = z.infer<typeof ProjectFitSchema>;
