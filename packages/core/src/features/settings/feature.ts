/**
 * Settings: owns the server's one `SettingsStore`. List it before the features that read settings;
 * they reach it through `settings()`.
 */
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ServerFeature } from "@/app/feature";
import { createSettingsStore, type SettingsStore } from "./settings-store";

export interface SettingsFeature extends ServerFeature {
  /** Throws before `routes` has run. */
  settings(): SettingsStore;
}

export function createSettingsFeature({
  defaultHarness,
}: {
  /** The harness of settings nobody has saved yet. */
  defaultHarness: HarnessId;
}): SettingsFeature {
  let settings: SettingsStore | undefined;
  return {
    name: "settings",
    settings() {
      if (settings === undefined) throw new Error("the settings feature has not opened its store");
      return settings;
    },
    routes({ store }) {
      settings = createSettingsStore({ store, defaultHarness });
    },
  };
}
