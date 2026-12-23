import { z } from "zod";

/** Which harness runs a tree. `claude` is added with its adapter. */
export const HarnessIdSchema = z.enum(["pi"]);
export type HarnessId = z.infer<typeof HarnessIdSchema>;

/** Every action a harness may or may not support (HP-3, CT-5). */
export const CAPABILITIES = [
  "fork",
  "setModel",
  "setThinking",
  "compact",
  "retry",
  "abort",
  "steer",
  "followUp",
  "backgroundWork",
  "terminal",
  "usage",
  "setupSteps",
  "settingsPanel",
  /** The adapter can hold a tool call until canopy approves or denies it (pi-kit NY-2a). */
  "toolApprovals",
  /** The adapter turns the harness's own asks into canopy prompt cards (pi-kit NY-1a). */
  "nativeAsks",
  /** The user's own agent definitions, which a new node can start as (sessions SP-3). */
  "agentProfiles",
] as const;
export const CapabilitySchema = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof CapabilitySchema>;

/** `reason` is shown on the disabled control. */
export const CapabilityStateSchema = z.discriminatedUnion("on", [
  z.object({ on: z.literal(true) }),
  z.object({ on: z.literal(false), reason: z.string().min(1) }),
]);
export type CapabilityState = z.infer<typeof CapabilityStateSchema>;

/** Zod 4 records keyed by an enum are exhaustive: every capability must be present. */
export const CapabilitiesSchema = z.record(CapabilitySchema, CapabilityStateSchema);
export type Capabilities = z.infer<typeof CapabilitiesSchema>;

/** Wording of the reason every flag carries on an archived tree. */
export const ARCHIVED_REASON = "This tree is archived and read-only.";

/**
 * The harness of a tree, whether it is archived, and what it can do. Rides on `TreeSummary` and
 * `ThreadHeader`, not on every graph node. An archived tree has no harness and is read-only, so it
 * carries neither a harness nor capabilities (Q5).
 */
export const TreeHarnessSchema = z.discriminatedUnion("archived", [
  z.object({ archived: z.literal(true) }),
  z.object({
    archived: z.literal(false),
    harness: HarnessIdSchema,
    capabilities: CapabilitiesSchema,
  }),
]);
export type TreeHarness = z.infer<typeof TreeHarnessSchema>;
