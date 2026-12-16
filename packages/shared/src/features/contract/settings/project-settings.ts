import { z } from "zod";
import { PiCheckProjectConfigSchema } from "../../api/endpoints";
import { GlobalSettingsSchema, ProjectSettingsSchema } from "../../projects/settings";
import { HarnessIdSchema } from "../harness";

/**
 * Project settings. `harness` is the harness new trees in this project use; it replaces the
 * engine switch.
 */
export const ProjectSettingsViewSchema = ProjectSettingsSchema.extend({
  harness: HarnessIdSchema,
});
export type ProjectSettingsView = z.infer<typeof ProjectSettingsViewSchema>;

export const GlobalSettingsViewSchema = GlobalSettingsSchema;
export type GlobalSettingsView = z.infer<typeof GlobalSettingsViewSchema>;

/** The project's check commands, formerly `PiCheckProjectConfig`. */
export const ProjectChecksViewSchema = PiCheckProjectConfigSchema;
export type ProjectChecksView = z.infer<typeof ProjectChecksViewSchema>;
