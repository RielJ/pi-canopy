import { z } from "zod";

/**
 * The thinking levels the Pi harness offers, in menu order. The contract only knows a level as a
 * non-empty string (each harness names its own, `ModelOption.thinkingLevels`), so the pi-shaped
 * list lives here, in the feature that renders the picker.
 */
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
