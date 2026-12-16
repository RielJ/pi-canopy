import { z } from "zod";
import {
  CacheFixSchema,
  DenyListsSchema,
  HostViewSchema,
  PiReleaseSchema,
} from "../../engine/engine-status";
import { ModelRefSchema } from "../../threads/run-settings";

export const HarnessHealthSchema = z.object({
  state: z.enum(["ok", "degraded", "missing"]),
  summary: z.string(),
});
export type HarnessHealth = z.infer<typeof HarnessHealthSchema>;

/** Today's engine status fields, renamed: only pi has hosts, a release and extension deny lists. */
export const PiHarnessPanelSchema = z.object({
  release: PiReleaseSchema,
  testedRange: z.string().min(1),
  cacheFix: CacheFixSchema,
  hosts: z.array(HostViewSchema),
  denyLists: DenyListsSchema,
  defaultDenyLists: DenyListsSchema,
});
export type PiHarnessPanel = z.infer<typeof PiHarnessPanelSchema>;

/** One harness's settings page. Another harness adds a variant with its own typed panel. */
export const HarnessSettingsViewSchema = z.discriminatedUnion("harness", [
  z.object({
    harness: z.literal("pi"),
    installed: z.boolean(),
    health: HarnessHealthSchema,
    /** SC-4. Null: none picked. */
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
