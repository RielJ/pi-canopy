import { describe, expect, expectTypeOf, it } from "vitest";
import type { Capabilities } from "@pi-canopy/shared/harness";
import { CapabilitiesSchema } from "@pi-canopy/shared/harness";
import { capabilityFlags, type CapabilityGrants, type Grant } from "../capabilities";
import type { Harness } from "../harness";

const off = { on: false, reason: "Not in this test." } as const;

const grants: CapabilityGrants = {
  abort: { on: true },
  steer: { on: true },
  followUp: { on: true },
  fork: { on: true, fork: async () => ({ ok: false, error: { kind: "unknown_entry" } }) },
  setModel: off,
  setThinking: off,
  compact: off,
  retry: off,
  terminal: off,
  backgroundWork: {
    on: true,
    backgroundRuns: async () => ({ ok: true, value: [] }),
    backgroundMemberFile: async () => ({ ok: false, error: { kind: "unknown_member" } }),
    backgroundMemberTranscript: async () => ({ ok: false, error: { kind: "unknown_member" } }),
  },
  usage: off,
  setupSteps: off,
  settingsPanel: off,
  toolApprovals: off,
  nativeAsks: off,
  agentProfiles: off,
};

describe("capability grants", () => {
  it("hides an optional method until the flag is checked", () => {
    expectTypeOf<Grant<"fork">>().not.toHaveProperty("fork");
    expectTypeOf<Harness["capabilities"]["fork"]>().not.toHaveProperty("fork");
    expectTypeOf<Harness>().not.toHaveProperty("fork");

    const grant: Grant<"fork"> = grants.fork;
    // @ts-expect-error: `fork` is reachable only after narrowing on `on`.
    void grant.fork;
    if (grant.on) {
      expectTypeOf(grant).toHaveProperty("fork");
    } else {
      expectTypeOf(grant).toHaveProperty("reason").toEqualTypeOf<string>();
    }
  });

  it("pins the required capabilities on", () => {
    expectTypeOf<CapabilityGrants["steer"]>().toEqualTypeOf<{ readonly on: true }>();
    const offSteer = { ...grants, steer: off };
    // @ts-expect-error: a required capability cannot be off.
    const _bad: CapabilityGrants = offSteer;
    void _bad;
  });

  it("projects to the shared flags without methods", () => {
    expectTypeOf(grants).toExtend<Capabilities>();
    const flags = capabilityFlags(grants);
    expect(CapabilitiesSchema.parse(flags)).toEqual(flags);
    expect(flags.fork).toEqual({ on: true });
    expect(flags.usage).toEqual(off);
  });
});
