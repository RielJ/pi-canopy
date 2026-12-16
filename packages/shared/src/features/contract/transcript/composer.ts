import { z } from "zod";
import { KeySchema } from "../keys";
import { RunSettingsViewSchema } from "../settings/run-settings";

/** How a message sent during an active run is delivered. */
export const WhenBusySchema = z.enum(["steer", "followUp", "interrupt"]);
export type WhenBusy = z.infer<typeof WhenBusySchema>;

/** Whether a run is active, what the composer offers while busy, and the run settings. */
export const ComposerStateSchema = z.object({
  running: z.boolean(),
  /** Filtered by the harness's capabilities. */
  busyOptions: z.array(WhenBusySchema),
  /** Shown while the parent has an open fork group. */
  banner: z
    .object({
      kind: z.literal("waiting_on_branches"),
      groupId: KeySchema,
      openBranches: z.number().int().min(0),
    })
    .nullable(),
  settings: RunSettingsViewSchema,
});
export type ComposerState = z.infer<typeof ComposerStateSchema>;
