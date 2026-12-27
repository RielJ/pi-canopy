import { CheckCommandsSchema, WorktreeSetupSchema } from "../project-setup/project-setup";
import { z } from "zod";
import { PreviewCommandsSchema } from "../previews/preview";
import { AbsolutePathSchema, BranchNameSchema, ProjectNameSchema } from "../projects/project";
import { ModelRefSchema, type ModelRef } from "../threads/thread-requests";
import { ThreadModeSchema } from "../threads/thread-fields";

/** Agents one tree runs at once when neither its project nor the global settings set a limit. */
export const DEFAULT_BUILD_CAP = 6;
/** Waves a driver launches before auto-wake stops. */
export const DEFAULT_DRIVER_WAVE_CAP = 5;
/** The most folders outside its worktrees a project lets agents read. */
export const MAX_READ_FOLDERS = 200;
/** The most `run` commands a project saves. */
export const MAX_RUN_COMMANDS = 100;

/**
 * How the agent gets a skill:
 * - `auto`: listed in the thread's skills catalog, so the agent loads it when the task matches.
 * - `manual`: left out of the catalog; it loads only when picked with `/` or named as
 *   `/skill:name`.
 * - `off`: never loads.
 */
export const SkillModeSchema = z.enum(["off", "manual", "auto"]);
export type SkillMode = z.infer<typeof SkillModeSchema>;

/**
 * On/off switches keyed by extension id. A missing key means "not set here": the next level
 * decides, then the default (on).
 */
export const SwitchesSchema = z.record(z.string().min(1), z.boolean());
export type Switches = z.infer<typeof SwitchesSchema>;

/** Skill modes keyed by skill name. A skill with no mode at any level is `manual`. */
export const SkillModesSchema = z.record(z.string().min(1), SkillModeSchema);
export type SkillModes = z.infer<typeof SkillModesSchema>;

/**
 * A command the user allowed `run` to start in this project without asking: the argv as approved.
 * A call matches when it starts with these tokens; it may add plain arguments after them, never
 * options. No shell, so every token is literal.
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

/** The fields every harness shares in the global settings. */
const GlobalSettingsBaseSchema = z.object({
  /** Agents each tree runs at once when its project sets no `buildLimit`. Not a cap across trees. */
  buildCap: z.int().min(1).default(DEFAULT_BUILD_CAP),
  /** Absent: the harness's own default model. */
  defaultModel: ModelRefSchema.optional(),
  /** Mode of a new root's HEAD when the request names none. */
  defaultMode: ThreadModeSchema.default("discuss"),
  /** Folders the browser and autocomplete may list. Absent: the user's home directory. */
  browseRoots: z.array(AbsolutePathSchema).optional(),
});

/**
 * Global settings. Skill modes and extension switches are pi's, so they sit in the `pi` variant,
 * like a project's. The shared fields default; `harness` has no default, so name it.
 */
export const GlobalSettingsViewSchema = z.discriminatedUnion("harness", [
  GlobalSettingsBaseSchema.extend({
    harness: z.literal("pi"),
    skills: SkillModesSchema.default({}),
    extensions: SwitchesSchema.default({}),
  }),
]);
export type GlobalSettingsView = z.infer<typeof GlobalSettingsViewSchema>;

/** The fields every harness shares. Absent `defaultModel` and `defaultMode` inherit the global. */
const ProjectSettingsBaseSchema = z.object({
  name: ProjectNameSchema,
  baseBranch: BranchNameSchema,
  defaultModel: ModelRefSchema.optional(),
  defaultMode: ThreadModeSchema.optional(),
  /** Agents each tree of this project runs at once. Absent: the global `buildCap`. */
  buildLimit: z.int().min(1).optional(),
  driverWaveCap: z.int().min(1).default(DEFAULT_DRIVER_WAVE_CAP),
  /** Commands `run` starts without asking, saved from an approval card ("Always allow"). */
  runCommands: z.array(RunCommandSchema).max(MAX_RUN_COMMANDS).default([]),
  /** Folders and files outside the worktree that agents read without asking ("Always allow"). */
  readFolders: z.array(AbsolutePathSchema).max(MAX_READ_FOLDERS).default([]),
  /** Long-running app commands a thread can preview. */
  previews: PreviewCommandsSchema.default([]),
  checkCommands: CheckCommandsSchema.default({}),
  worktreeSetup: WorktreeSetupSchema.default({ install: null, copyFiles: [] }),
});

/**
 * Project settings. `harness` is the harness new trees in this project use. Skill modes and
 * extension switches are pi's, so they sit in the `pi` variant.
 */
export const ProjectSettingsViewSchema = z.discriminatedUnion("harness", [
  ProjectSettingsBaseSchema.extend({
    harness: z.literal("pi"),
    skills: SkillModesSchema.default({}),
    extensions: SwitchesSchema.default({}),
  }),
]);
export type ProjectSettingsView = z.infer<typeof ProjectSettingsViewSchema>;

/** The project's check commands. Missing fields inherit the global check rules. */
export const ProjectChecksViewSchema = z.object({
  reuse: z.boolean().optional(),
  neverReuse: z.array(z.string().min(1)).optional(),
  produces: z.array(z.string().min(1)).optional(),
  keyEnv: z.array(z.string().min(1)).optional(),
  extraKeyPaths: z.array(z.string().min(1)).optional(),
});
export type ProjectChecksView = z.infer<typeof ProjectChecksViewSchema>;

/** A skill with no mode at any level. */
export const DEFAULT_SKILL_MODE: SkillMode = "manual";

/** An extension with no switch at any level: on, as in pi. */
export const DEFAULT_EXTENSION_ENABLED = true;

type SkillLevels = {
  readonly name: string;
  readonly global: { readonly skills: Readonly<SkillModes> };
  /** Absent: no project level (the global Settings tab). */
  readonly project?: { readonly skills: Readonly<SkillModes> } | undefined;
};

/** Skill `name`'s mode: the project's, else the global one, else manual. */
export function skillMode({ name, global, project }: SkillLevels): SkillMode {
  return project?.skills[name] ?? global.skills[name] ?? DEFAULT_SKILL_MODE;
}

type SwitchLevels = {
  readonly name: string;
  readonly global: { readonly extensions: Readonly<Switches> };
  /** Absent: no project level (the global Settings tab). */
  readonly project?: { readonly extensions: Readonly<Switches> } | undefined;
};

/** Whether extension `name` is on: the project switch, else the global switch, else on. */
export function isExtensionEnabled({ name, global, project }: SwitchLevels): boolean {
  return project?.extensions[name] ?? global.extensions[name] ?? DEFAULT_EXTENSION_ENABLED;
}

/** The model a new thread in the project starts with: project default, else global, else null. */
export function effectiveDefaultModel(input: {
  readonly global: { readonly defaultModel?: ModelRef | undefined };
  readonly project: { readonly defaultModel?: ModelRef | undefined };
}): ModelRef | null {
  return input.project.defaultModel ?? input.global.defaultModel ?? null;
}
