/**
 * The harness registry (§5): harness id → adapter. Core looks an adapter up by the id a tree
 * record carries, then reads its capability flags; it never branches on the id (AR-2).
 *
 * `health()` on an adapter can be slow (pi starts a host), so the registry keeps the last report
 * per id. Reads use `lastHealth`; `checkHealth` refreshes it.
 */
import type { Capabilities, HarnessId } from "@pi-canopy/shared/harness";
import { capabilityFlags } from "../port/capabilities";
import type { Harness, HealthReport } from "../port/harness";
import { err, ok, type Result } from "../port/result";

export type UnknownHarness = { readonly kind: "unknown_harness"; readonly id: string };

/** The last health report, or `unknown` before the first check. */
export type HarnessHealth = HealthReport | { readonly kind: "unknown" };

export type RegisteredHarness = {
  readonly harness: Harness;
  /** Stops what the adapter runs (hosts, timers) when the server closes. */
  readonly shutdown?: () => Promise<void>;
};

export interface HarnessRegistry {
  get(id: string): Result<Harness, UnknownHarness>;
  capabilities(id: string): Result<Capabilities, UnknownHarness>;
  /** Asks the adapter and keeps the report. */
  checkHealth(id: string): Promise<Result<HealthReport, UnknownHarness>>;
  lastHealth(id: string): Result<HarnessHealth, UnknownHarness>;
  /** The registered ids, in registration order. */
  ids(): readonly HarnessId[];
  shutdown(): Promise<void>;
}

export function createHarnessRegistry(entries: readonly RegisteredHarness[]): HarnessRegistry {
  const byId = new Map<string, RegisteredHarness>();
  for (const entry of entries) {
    if (byId.has(entry.harness.id)) {
      throw new Error(`harness ${entry.harness.id} is registered twice`);
    }
    byId.set(entry.harness.id, entry);
  }
  const health = new Map<string, HealthReport>();

  const get = (id: string): Result<Harness, UnknownHarness> => {
    const entry = byId.get(id);
    return entry === undefined ? err({ kind: "unknown_harness", id }) : ok(entry.harness);
  };

  return {
    get,
    capabilities(id) {
      const found = get(id);
      return found.ok ? ok(capabilityFlags(found.value.capabilities)) : found;
    },
    async checkHealth(id) {
      const found = get(id);
      if (!found.ok) return found;
      const report = await found.value.health();
      health.set(id, report);
      return ok(report);
    },
    lastHealth(id) {
      const found = get(id);
      if (!found.ok) return found;
      return ok(health.get(id) ?? { kind: "unknown" });
    },
    ids: () => [...byId.values()].map((entry) => entry.harness.id),
    async shutdown() {
      const results = await Promise.allSettled(
        [...byId.values()].map((entry) => entry.shutdown?.()),
      );
      const failed = results.find((result) => result.status === "rejected");
      if (failed !== undefined) throw failed.reason;
    },
  };
}
