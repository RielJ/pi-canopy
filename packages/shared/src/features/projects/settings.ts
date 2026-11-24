import { z } from "zod";
import { type ModelRef, ModelRefSchema } from "../threads/run-settings";
import { ThreadModeSchema } from "../threads/thread-fields";
import { AbsolutePathSchema, BranchNameSchema, ProjectNameSchema } from "./project";

/**
 * Project and global settings (loop factory spec FR-P8, FR-P9, FR-S2, FR-E2). Stored server-side
 * only: global in `~/.config/pi-canopy/config.json`, per project in
 * `~/.config/pi-canopy/projects/<id>.json`. The repo is never written.
 */

/** The global build cap when none is set: the base spec's queue size (FR-P9). */
export const DEFAULT_BUILD_CAP = 2;
/** Waves a driver launches before auto-wake stops (FR-I10). */
export const DEFAULT_DRIVER_WAVE_CAP = 5;
/** A skill with no switch at any level is on (FR-S2). */
export const DEFAULT_SKILL_ENABLED = true;
/** An extension with no switch at any level is off (FR-E2). */
export const DEFAULT_EXTENSION_ENABLED = false;

/**
 * On/off switches keyed by skill name or extension id. A missing key means "not set here": the
 * next level decides, then the default (`DEFAULT_SKILL_ENABLED`, `DEFAULT_EXTENSION_ENABLED`).
 */
export const SwitchesSchema = z.record(z.string().min(1), z.boolean());
export type Switches = z.infer<typeof SwitchesSchema>;

/** Global settings (FR-P9). Parse an empty object to get the defaults. */
export const GlobalSettingsSchema = z.object({
  /** Build runs that execute at once across all projects (FR-Q1). */
  buildCap: z.int().min(1).default(DEFAULT_BUILD_CAP),
  /** Absent: the pi CLI default model (`~/.pi/agent/settings.json`). */
  defaultModel: ModelRefSchema.optional(),
  /** Mode of a new root's HEAD when the request names none. */
  defaultMode: ThreadModeSchema.default("discuss"),
  skills: SwitchesSchema.default({}),
  extensions: SwitchesSchema.default({}),
  /** Folders the browser and autocomplete may list (FR-P10). Absent: the user's home directory. */
  browseRoots: z.array(AbsolutePathSchema).optional(),
});
export type GlobalSettings = z.infer<typeof GlobalSettingsSchema>;

/**
 * Project settings (FR-P8). `name` and `baseBranch` mirror the `canopy.projects` record; the server
 * writes both on save. Absent `defaultModel` and `defaultMode` inherit the global values.
 */
export const ProjectSettingsSchema = z.object({
  name: ProjectNameSchema,
  baseBranch: BranchNameSchema,
  defaultModel: ModelRefSchema.optional(),
  defaultMode: ThreadModeSchema.optional(),
  /** A lower build limit for this project. Capped by the global `buildCap` (`effectiveBuildLimit`). */
  buildLimit: z.int().min(1).optional(),
  skills: SwitchesSchema.default({}),
  extensions: SwitchesSchema.default({}),
  driverWaveCap: z.int().min(1).default(DEFAULT_DRIVER_WAVE_CAP),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

type SwitchLevels = {
  name: string;
  global: Pick<GlobalSettings, "skills" | "extensions">;
  /** Absent: no project level (global Settings tab). */
  project?: Pick<ProjectSettings, "skills" | "extensions"> | undefined;
};

/** Whether skill `name` is on: the project switch, else the global switch, else on (FR-S2). */
export function isSkillEnabled({ name, global, project }: SwitchLevels): boolean {
  return project?.skills[name] ?? global.skills[name] ?? DEFAULT_SKILL_ENABLED;
}

/** Whether extension `id` is on: the project switch, else the global switch, else off (FR-E2). */
export function isExtensionEnabled({ name, global, project }: SwitchLevels): boolean {
  return project?.extensions[name] ?? global.extensions[name] ?? DEFAULT_EXTENSION_ENABLED;
}

/** Build slots of one project (FR-Q2): its `buildLimit`, never above the global cap. */
export function effectiveBuildLimit(input: {
  global: Pick<GlobalSettings, "buildCap">;
  project: Pick<ProjectSettings, "buildLimit">;
}): number {
  const { global, project } = input;
  return Math.min(project.buildLimit ?? global.buildCap, global.buildCap);
}

/** The model a new thread in the project starts with: project default, else global, else null. */
export function effectiveDefaultModel(input: {
  global: Pick<GlobalSettings, "defaultModel">;
  project: Pick<ProjectSettings, "defaultModel">;
}): ModelRef | null {
  return input.project.defaultModel ?? input.global.defaultModel ?? null;
}
