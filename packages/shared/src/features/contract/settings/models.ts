import { z } from "zod";
import { ModelRefSchema } from "../../threads/run-settings";
import { HarnessIdSchema } from "../harness";

/** One entry of a model picker. The harness defines its own thinking levels (Q8). */
export const ModelOptionSchema = z.object({
  provider: z.string().min(1),
  id: z.string().min(1),
  name: z.string(),
  shortName: z.string(),
  /** Empty: the model has no thinking control. */
  thinkingLevels: z.array(z.string().min(1)),
});
export type ModelOption = z.infer<typeof ModelOptionSchema>;

/** `GET /models?harness=`. */
export const ModelsViewSchema = z.object({
  harness: HarnessIdSchema,
  models: z.array(ModelOptionSchema),
  defaultModel: ModelRefSchema.nullable(),
});
export type ModelsView = z.infer<typeof ModelsViewSchema>;
