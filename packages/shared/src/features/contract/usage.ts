import { z } from "zod";

/**
 * A turn's usage footer. `null` means the harness does not report the number (US-2); `0` means it
 * reported zero. The two are never the same.
 */
export const UsageViewSchema = z.object({
  /** Display name of the model the harness answered with. */
  model: z.string(),
  input: z.number().int().min(0),
  output: z.number().int().min(0),
  cacheRead: z.number().int().min(0).nullable(),
  cacheWrite: z.number().int().min(0).nullable(),
});
export type UsageView = z.infer<typeof UsageViewSchema>;
