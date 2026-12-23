import { BuildExecutionSchema } from "@pi-canopy/shared/threads/thread-fields";
import {
  InstructionsSchema,
  ModelRefSchema,
  NeedsYouModeSchema,
  ThinkingLevelSchema,
} from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";

/** What a node starts as, copied when it was proposed: a later edit of the source changes nothing. */
const StartAsSchema = z.object({
  /** One of the user's agent definitions. */
  profile: z.object({ name: z.string().min(1), instructions: z.string().min(1) }).optional(),
  /** Skills it reads first; `path` is the `SKILL.md`. */
  skills: z.array(z.object({ name: z.string().min(1), path: z.string().min(1) })).optional(),
});

/**
 * A thread's own run settings, as stored. An absent field inherits (root, then global). The fields
 * are the ones `RunSettingsPatchSchema` can set, and `startAs`, which only `propose_children` sets.
 */
export const RunSettingsSchema = z.object({
  model: ModelRefSchema.optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
  needsYouMode: NeedsYouModeSchema.optional(),
  buildExecution: BuildExecutionSchema.optional(),
  autoComplete: z.boolean().optional(),
  extraInstructions: InstructionsSchema.optional(),
  startAs: StartAsSchema.optional(),
});
export type RunSettings = z.infer<typeof RunSettingsSchema>;
export type StartAs = z.infer<typeof StartAsSchema>;
