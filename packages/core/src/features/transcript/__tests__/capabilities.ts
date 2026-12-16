import {
  CAPABILITIES,
  CapabilitiesSchema,
  type Capabilities,
  type Capability,
} from "@pi-canopy/shared/harness";

/** Every capability on, except those named in `off`. */
export function capabilitiesWith(off: readonly Capability[] = []): Capabilities {
  return CapabilitiesSchema.parse(
    Object.fromEntries(
      CAPABILITIES.map((capability) => [
        capability,
        off.includes(capability) ? { on: false, reason: "Off in this test." } : { on: true },
      ]),
    ),
  );
}
