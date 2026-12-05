import { z } from "zod";
import { PreviewCommandsSchema } from "../previews/preview";
import { type ModelRef, ModelRefSchema } from "../threads/run-settings";
import { ThreadModeSchema } from "../threads/thread-fields";
import { AbsolutePathSchema, BranchNameSchema, ProjectNameSchema } from "./project";

/**
 * Project and global settings (loop factory spec FR-P8, FR-P9, FR-S2, FR-E2). Stored server-side
 * only: global in `~/.config/pi-canopy/config.json`, per project in
 * `~/.config/pi-canopy/projects/<id>.json`. The repo is never written.
 */

/** Builds a project runs at once when neither it nor the global settings set a limit (FR-P9). */
export const DEFAULT_BUILD_CAP = 2;
/** Waves a driver launches before auto-wake stops (FR-I10). */
export const DEFAULT_DRIVER_WAVE_CAP = 5;
/**
 * How the agent gets a skill (FR-S2):
 * - `auto`: listed in the thread's skills catalog, so the agent loads it when the task matches.
 * - `manual`: left out of the catalog; it loads only when picked with `/` or named as
 *   `/skill:name`. pi's `disable-model-invocation`, chosen per project.
 * - `off`: never loads.
 */
export const SkillModeSchema = z.enum(["off", "manual", "auto"]);
export type SkillMode = z.infer<typeof SkillModeSchema>;

/** A skill with no mode at any level is manual, so the catalog holds only skills chosen for it. */
export const DEFAULT_SKILL_MODE: SkillMode = "manual";
/** An extension with no switch at any level is off (FR-E2). */
export const DEFAULT_EXTENSION_ENABLED = false;

/**
 * On/off switches keyed by extension id. A missing key means "not set here": the next level
 * decides, then the default (`DEFAULT_EXTENSION_ENABLED`). Skills use `SkillModesSchema`.
 */
export const SwitchesSchema = z.record(z.string().min(1), z.boolean());
export type Switches = z.infer<typeof SwitchesSchema>;

/**
 * Skill modes keyed by skill name. A boolean is a switch written before modes existed: `true`
 * reads as `auto` (it was in the catalog), `false` as `off`. Writes store modes only.
 */
export const SkillModesSchema = z.record(
  z.string().min(1),
  z.union([SkillModeSchema, z.boolean().transform((on): SkillMode => (on ? "auto" : "off"))]),
);
export type SkillModes = z.output<typeof SkillModesSchema>;

/** The most `run` commands a project saves. */
export const MAX_RUN_COMMANDS = 100;

/**
 * A command the user allowed `run` to start in this project without asking: the argv as approved.
 * A call matches when it starts with these tokens; it may add plain arguments (a test file) after
 * them, never options. No shell, so every token is literal.
 */
export const RunCommandSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(500)
      .refine((token) => !token.includes("\0"), "A token cannot contain a NUL byte"),
  )
  .min(1)
  .max(32);
export type RunCommand = z.infer<typeof RunCommandSchema>;

/** `commands` plus `argv`, unless it is already there. */
export function withRunCommand(commands: readonly RunCommand[], argv: RunCommand): RunCommand[] {
  const key = JSON.stringify(argv);
  return commands.some((each) => JSON.stringify(each) === key)
    ? [...commands]
    : [...commands, argv];
}

/** Global settings (FR-P9). Parse an empty object to get the defaults. */
export const GlobalSettingsSchema = z.object({
  /** Builds a project runs at once when it sets no `buildLimit` (FR-Q2). Not a cap across projects. */
  buildCap: z.int().min(1).default(DEFAULT_BUILD_CAP),
  /** Absent: the pi CLI default model (`~/.pi/agent/settings.json`). */
  defaultModel: ModelRefSchema.optional(),
  /** Mode of a new root's HEAD when the request names none. */
  defaultMode: ThreadModeSchema.default("discuss"),
  skills: SkillModesSchema.default({}),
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
  /** Builds this project runs at once; any whole number. Absent: the global `buildCap`. */
  buildLimit: z.int().min(1).optional(),
  skills: SkillModesSchema.default({}),
  extensions: SwitchesSchema.default({}),
  driverWaveCap: z.int().min(1).default(DEFAULT_DRIVER_WAVE_CAP),
  /** Commands `run` starts without asking, saved from an approval card ("Always allow"). */
  runCommands: z.array(RunCommandSchema).max(MAX_RUN_COMMANDS).default([]),
  /** Long-running app commands a thread can preview (`.pi/plans/preview-spec.md`). */
  previews: PreviewCommandsSchema.default([]),
});
export type ProjectSettings = z.infer<typeof ProjectSettingsSchema>;

type SwitchLevels = {
  name: string;
  global: Pick<GlobalSettings, "skills" | "extensions">;
  /** Absent: no project level (global Settings tab). */
  project?: Pick<ProjectSettings, "skills" | "extensions"> | undefined;
};

type SkillLevels = {
  name: string;
  global: { readonly skills: Readonly<SkillModes> };
  /** Absent: no project level (global Settings tab). */
  project?: { readonly skills: Readonly<SkillModes> } | undefined;
};

/** Skill `name`'s mode: the project's, else the global one, else manual (FR-S2). */
export function skillMode({ name, global, project }: SkillLevels): SkillMode {
  return project?.skills[name] ?? global.skills[name] ?? DEFAULT_SKILL_MODE;
}

/** Whether skill `name` can load at all: its mode is not `off`. */
export function isSkillEnabled(levels: SkillLevels): boolean {
  return skillMode(levels) !== "off";
}

/** Whether extension `id` is on: the project switch, else the global switch, else off (FR-E2). */
export function isExtensionEnabled({ name, global, project }: SwitchLevels): boolean {
  return project?.extensions[name] ?? global.extensions[name] ?? DEFAULT_EXTENSION_ENABLED;
}

/** Build slots of one project (FR-Q2): its own `buildLimit`, else the global default `buildCap`. */
export function effectiveBuildLimit(input: {
  global: Pick<GlobalSettings, "buildCap">;
  project: Pick<ProjectSettings, "buildLimit">;
}): number {
  const { global, project } = input;
  return project.buildLimit ?? global.buildCap;
}

/** The model a new thread in the project starts with: project default, else global, else null. */
export function effectiveDefaultModel(input: {
  global: Pick<GlobalSettings, "defaultModel">;
  project: Pick<ProjectSettings, "defaultModel">;
}): ModelRef | null {
  return input.project.defaultModel ?? input.global.defaultModel ?? null;
}
