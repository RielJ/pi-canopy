import type { HarnessId } from "@pi-canopy/shared/harness";
import type { HarnessEntry } from "@pi-canopy/shared/settings/harness-settings";

export interface HarnessRow {
  readonly name: HarnessId;
  readonly label: string;
  readonly tone: "secondary" | "destructive";
  readonly summary: string;
  readonly fixHint?: string | undefined;
  /** Whether a project can pick it now. */
  readonly usable: boolean;
}

export function harnessRow(entry: HarnessEntry): HarnessRow {
  switch (entry.state) {
    case "ready": {
      const { harness: name, health } = entry.settings;
      const { state, summary, fixHint } = health;
      return state === "ok"
        ? { name, label: "Ready", tone: "secondary", summary, usable: true }
        : { name, label: "Needs attention", tone: "destructive", summary, fixHint, usable: false };
    }
    case "failed":
      return {
        name: entry.harness,
        label: "Did not load",
        tone: "destructive",
        summary: entry.reason,
        fixHint: entry.fixHint,
        usable: false,
      };
    case "noSettings":
      return {
        name: entry.harness,
        label: "No settings",
        tone: "secondary",
        summary: entry.reason,
        usable: true,
      };
    default: {
      const _exhaustive: never = entry;
      return _exhaustive;
    }
  }
}
