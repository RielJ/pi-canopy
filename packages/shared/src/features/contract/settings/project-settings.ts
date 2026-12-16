import { z } from "zod";
import { PiCheckProjectConfigSchema } from "../../api/endpoints";
import { GlobalSettingsSchema, ProjectSettingsSchema } from "../../projects/settings";
import { HarnessIdSchema } from "../harness";

/**
 * Project settings. `harness` is the harness new trees in this project use; it replaces the
 * engine switch. Only `pi` is selectable: `durable` is for archived trees.
 */
export const ProjectSettingsViewSchema = ProjectSettingsSchema.extend({
  harness: HarnessIdSchema.refine((h) => h !== "durable", {
    message: "a new tree cannot use the durable harness",
  }),
});
export type ProjectSettingsView = z.infer<typeof ProjectSettingsViewSchema>;

export const GlobalSettingsViewSchema = GlobalSettingsSchema;
export type GlobalSettingsView = z.infer<typeof GlobalSettingsViewSchema>;

/** The project's check commands, formerly `PiCheckProjectConfig`. */
export const ProjectChecksViewSchema = PiCheckProjectConfigSchema;
export type ProjectChecksView = z.infer<typeof ProjectChecksViewSchema>;
