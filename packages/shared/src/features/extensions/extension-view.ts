import { z } from "zod";
import { AbsolutePathSchema } from "../projects/project";
import { ExtensionIdSchema } from "../threads/picks";
import { InstallScopeSchema, InstalledBySchema } from "../installs/install";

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
 * - `toolsNeedRestart`: `true` when the extension is enabled and registers tools the server did not
 *   load at start (F19). Its hooks and prompt section run; its tools need a server restart.
 *   Absent otherwise.
 * - `scope`: which settings own it. A package listed in `<project>/.pi/settings.json` is `project`;
 *   one in `~/.pi/agent/settings.json` is `global` (install spec FR-32, FR-33).
 * - `installedBy`: `canopy` when pi-canopy installed the package; `local` otherwise (FR-24).
 * - `builtIn`: what pi-canopy runs in its place. The extension itself never loads in a thread, so
 *   its switch has no effect. Absent for every other extension.
 */
export const ExtensionViewSchema = z.object({
  id: ExtensionIdSchema,
  path: AbsolutePathSchema,
  source: ExtensionSourceSchema,
  scope: InstallScopeSchema,
  installedBy: InstalledBySchema,
  enabled: z.boolean(),
  level: ExtensionLevelSchema,
  skipped: z.array(z.string()),
  toolsNeedRestart: z.literal(true).optional(),
  builtIn: z.string().optional(),
});
export type ExtensionView = z.infer<typeof ExtensionViewSchema>;
