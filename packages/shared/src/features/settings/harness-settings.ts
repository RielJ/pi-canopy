import { z } from "zod";
import { ModelRefSchema } from "../threads/thread-requests";
import { PiHarnessPanelSchema } from "./pi-panel";

export const HarnessHealthSchema = z.object({
  state: z.enum(["ok", "degraded", "missing"]),
  summary: z.string(),
  /** What the user does to bring the harness back (FH-1); absent when `state` is `ok`. */
  fixHint: z.string().optional(),
});
export type HarnessHealth = z.infer<typeof HarnessHealthSchema>;

/** One harness's settings page. Another harness adds a variant with its own typed panel. */
export const HarnessSettingsViewSchema = z.discriminatedUnion("harness", [
  z.object({
    harness: z.literal("pi"),
    installed: z.boolean(),
    health: HarnessHealthSchema,
    /** Null: none picked. */
    smallModel: ModelRefSchema.nullable(),
    panel: PiHarnessPanelSchema,
  }),
]);
export type HarnessSettingsView = z.infer<typeof HarnessSettingsViewSchema>;

/** `GET /harnesses`. */
export const ListHarnessesResponseSchema = z.object({
  harnesses: z.array(HarnessSettingsViewSchema),
});
export type ListHarnessesResponse = z.infer<typeof ListHarnessesResponseSchema>;

/** `PUT /harnesses/pi/small-model`. */
export const SetSmallModelRequestSchema = z.object({
  requestId: z.string().min(1),
  smallModel: ModelRefSchema.nullable(),
});
export type SetSmallModelRequest = z.infer<typeof SetSmallModelRequestSchema>;
