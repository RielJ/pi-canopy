import { BuildExecutionSchema } from "@pi-canopy/shared/threads/thread-fields";
import {
  InstructionsSchema,
  ModelRefSchema,
  NeedsYouModeSchema,
  ThinkingLevelSchema,
} from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";

/**
 * A thread's own run settings, as stored. An absent field inherits (root, then global). The fields
 * are the ones `RunSettingsPatchSchema` can set.
 */
export const RunSettingsSchema = z.object({
  model: ModelRefSchema.optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
  needsYouMode: NeedsYouModeSchema.optional(),
  buildExecution: BuildExecutionSchema.optional(),
  autoComplete: z.boolean().optional(),
  extraInstructions: InstructionsSchema.optional(),
});
export type RunSettings = z.infer<typeof RunSettingsSchema>;
