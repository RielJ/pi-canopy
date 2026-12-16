import { z } from "zod";
import {
  BuildExecutionSchema,
  ModelRefSchema,
  NeedsYouModeSchema,
} from "../../threads/run-settings";

/**
 * The effective run settings of a thread. Same as the old view, but `thinkingLevel` is a plain
 * string: each harness names its own levels (`ModelOption.thinkingLevels`).
 */
export const RunSettingsViewSchema = z.object({
  /** Null while no model is configured. */
  model: ModelRefSchema.nullable(),
  /** Null: none set, so the model's default applies. */
  thinkingLevel: z.string().min(1).nullable(),
  needsYouMode: NeedsYouModeSchema,
  buildExecution: BuildExecutionSchema,
  /** Branches only: start the completion turn when a build run ends without a failure. */
  autoComplete: z.boolean(),
  /** Added to the agent's system context. Null when none. */
  extraInstructions: z.string().nullable(),
});
export type RunSettingsView = z.infer<typeof RunSettingsViewSchema>;
