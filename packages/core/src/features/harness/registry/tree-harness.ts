import { type Capabilities, type HarnessId, type TreeHarness } from "@pi-canopy/shared/harness";
import type { HarnessHealth, HarnessRegistry } from "./registry";

/** Every capability off with one reason. */
function allOff(reason: string): Capabilities {
  const off = { on: false, reason } as const;
  return {
    fork: off,
    setModel: off,
    setThinking: off,
    compact: off,
    retry: off,
    abort: off,
    steer: off,
    followUp: off,
    backgroundWork: off,
    terminal: off,
    usage: off,
    setupSteps: off,
    settingsPanel: off,
    toolApprovals: off,
    nativeAsks: off,
    agentProfiles: off,
  };
}

function offlineReason(args: {
  readonly id: HarnessId;
  readonly health: HarnessHealth;
}): string | null {
  const { id, health } = args;
  switch (health.kind) {
    case "available":
    case "unknown":
      return null;
    case "unavailable":
      return `The ${id} harness is offline: ${health.reason} ${health.fixHint}`;
    default: {
      const _exhaustive: never = health;
      return _exhaustive;
    }
  }
}

/**
 * A tree's harness as the web sees it. Archived trees carry no capabilities. A tree whose harness
 * is unregistered or last reported unavailable shows as offline (FH-1): every capability is off
 * with the reason, so each control says why. The contract has no separate offline flag, so this is
 * how offline reaches the UI. The node records are not touched.
 */
export function treeHarnessView(args: {
  readonly registry: HarnessRegistry;
  readonly harness: HarnessId;
  readonly archived: boolean;
}): TreeHarness {
  const { registry, harness, archived } = args;
  if (archived) return { archived: true };
  const capabilities = registry.capabilities(harness);
  const health = registry.lastHealth(harness);
  if (!capabilities.ok || !health.ok) {
    return {
      archived: false,
      harness,
      capabilities: allOff(`The ${harness} harness is not registered in this canopy.`),
    };
  }
  const offline = offlineReason({ id: harness, health: health.value });
  if (offline !== null) return { archived: false, harness, capabilities: allOff(offline) };
  return { archived: false, harness, capabilities: capabilities.value };
}
