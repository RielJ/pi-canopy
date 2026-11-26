/**
 * Run settings (W10.3): the effective values and the overrides they resolve from.
 *
 * Settings resolve global → root → thread (spec §5, §12.3). The global values come from the server
 * config. A HEAD's `ThreadDoc.settings` is the root level: it applies to the HEAD itself and is the
 * default of every thread in that root. A thread's own `settings` masks the root's, field by field.
 */
import { z } from "zod";

export const ModelRefSchema = z.object({ provider: z.string(), id: z.string() });
export type ModelRef = z.infer<typeof ModelRefSchema>;

/** Mirrors pi-ai's `ModelThinkingLevel` without importing pi-ai into shared. */
export const ThinkingLevelSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

/** §12.3 Needs-you mode, resolved global → root → thread. */
export const NeedsYouModeSchema = z.enum(["ask_user", "text"]);
export type NeedsYouMode = z.infer<typeof NeedsYouModeSchema>;

/**
 * Needs-you mode with no override anywhere: `text`, so a thread whose turn ends without it being
 * Done shows Needs you, whether or not the agent called `ask_user` (§12.3).
 */
export const DEFAULT_NEEDS_YOU_MODE: NeedsYouMode = "text";

/**
 * How a build run gets its slot (W10.3, W7.2). `queued` waits for a build slot; `off_queue` starts
 * at once and does not count against the cap. Every build has its own worktree either way.
 */
export const BuildExecutionSchema = z.enum(["queued", "off_queue"]);
export type BuildExecution = z.infer<typeof BuildExecutionSchema>;

/** The effective run settings of a thread (W10.3), resolved global → root → thread. */
export const RunSettingsViewSchema = z.object({
  /** Null while no model is configured. */
  model: ModelRefSchema.nullable(),
  /** Null: none set, so the model's default applies. */
  thinkingLevel: ThinkingLevelSchema.nullable(),
  needsYouMode: NeedsYouModeSchema,
  buildExecution: BuildExecutionSchema,
  /** Branches only: start the completion turn when a build run ends without a failure. */
  autoComplete: z.boolean(),
  /** Added to the agent's system context. Null when none. */
  extraInstructions: z.string().nullable(),
});
export type RunSettingsView = z.infer<typeof RunSettingsViewSchema>;

/** The run settings a thread has with no overrides anywhere. A new object on every call. */
export function defaultRunSettingsView(): RunSettingsView {
  return {
    model: null,
    thinkingLevel: null,
    needsYouMode: DEFAULT_NEEDS_YOU_MODE,
    buildExecution: "queued",
    autoComplete: false,
    extraInstructions: null,
  };
}

/**
 * Overrides stored on a `ThreadDoc` (`settings`). A missing field inherits from the next level up.
 * There is no "explicitly unset" value: clearing an override inherits again.
 */
export const RunSettingsOverridesSchema = z.object({
  model: ModelRefSchema.optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
  needsYouMode: NeedsYouModeSchema.optional(),
  buildExecution: BuildExecutionSchema.optional(),
  autoComplete: z.boolean().optional(),
  extraInstructions: z.string().optional(),
});
export type RunSettingsOverrides = z.infer<typeof RunSettingsOverridesSchema>;

/** A change to overrides: a value sets the field, `null` clears it, `undefined` leaves it. */
export type RunSettingsChange = {
  readonly [K in keyof RunSettingsOverrides]?: RunSettingsOverrides[K] | null;
};

const FIELDS = [
  "model",
  "thinkingLevel",
  "needsYouMode",
  "buildExecution",
  "autoComplete",
  "extraInstructions",
] as const satisfies readonly (keyof RunSettingsOverrides & keyof RunSettingsView)[];

/** Each field: the thread's override, else the root's, else `global`. */
export function resolveRunSettings(input: {
  global: RunSettingsView;
  root?: RunSettingsOverrides | undefined;
  thread?: RunSettingsOverrides | undefined;
}): RunSettingsView {
  const { global, root, thread } = input;
  return {
    model: thread?.model ?? root?.model ?? global.model,
    thinkingLevel: thread?.thinkingLevel ?? root?.thinkingLevel ?? global.thinkingLevel,
    needsYouMode: thread?.needsYouMode ?? root?.needsYouMode ?? global.needsYouMode,
    buildExecution: thread?.buildExecution ?? root?.buildExecution ?? global.buildExecution,
    autoComplete: thread?.autoComplete ?? root?.autoComplete ?? global.autoComplete,
    extraInstructions:
      thread?.extraInstructions ?? root?.extraInstructions ?? global.extraInstructions,
  };
}

/** New overrides with `change` applied; `overrides` is not modified. */
export function applyRunSettingsPatch(
  overrides: RunSettingsOverrides | undefined,
  change: RunSettingsChange,
): RunSettingsOverrides {
  const next: Record<string, unknown> = { ...overrides };
  for (const field of FIELDS) {
    const value = change[field];
    if (value === null) delete next[field];
    else if (value !== undefined) next[field] = value;
  }
  // Every key came from `overrides` or from `change`, so the shape holds.
  return RunSettingsOverridesSchema.parse(next);
}
