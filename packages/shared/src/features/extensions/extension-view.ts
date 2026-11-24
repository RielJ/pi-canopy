import { z } from "zod";
import { AbsolutePathSchema } from "../projects/project";
import { ExtensionIdSchema } from "../threads/picks";

/**
 * Where an extension was detected (loop factory FR-E1): `~/.pi/agent/extensions`, the project's
 * `.pi/extensions`, or a pi package named in pi's `settings.json`.
 */
export const ExtensionSourceSchema = z.enum(["global", "project", "package"]);
export type ExtensionSource = z.infer<typeof ExtensionSourceSchema>;

/**
 * Support level from the recording run (FR-E3). `unknown` until the extension is first enabled,
 * and again after its file changes (mtime or size).
 */
export const ExtensionLevelSchema = z.enum(["unknown", "supported", "partial", "unsupported"]);
export type ExtensionLevel = z.infer<typeof ExtensionLevelSchema>;

/**
 * One extension as Settings shows it (FR-E1–E3).
 * - `enabled`: the effective switch for the project (`isExtensionEnabled`).
 * - `skipped`: the skipped API calls the recorder saw (FR-E6), such as `registerCommand`.
 */
export const ExtensionViewSchema = z.object({
  id: ExtensionIdSchema,
  path: AbsolutePathSchema,
  source: ExtensionSourceSchema,
  enabled: z.boolean(),
  level: ExtensionLevelSchema,
  skipped: z.array(z.string()),
});
export type ExtensionView = z.infer<typeof ExtensionViewSchema>;
