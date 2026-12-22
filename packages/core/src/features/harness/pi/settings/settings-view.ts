/**
 * What Settings shows about pi (F33): health, the small model, and the engine panel (the release new
 * hosts load, the extension-cache fix, each running host, the deny-lists). Copied from the server's
 * `engine/status/engine-status.ts`. A host class without a saved deny-list uses canopy's default.
 */
import {
  type DenyEntry as HostDenyEntry,
  NODE_DENY_LIST,
  TERMINAL_DENY_LIST,
} from "@pi-canopy/host/protocol/deny-defaults";
import type { ReleaseChoice } from "@pi-canopy/host/protocol/release";
import { TESTED_PI_RANGE } from "@pi-canopy/host/protocol/versions";
import type { HarnessSettingsView } from "@pi-canopy/shared/settings/harness-settings";
import type {
  CacheFix,
  DenyEntry,
  DenyLists,
  HostView,
  PiRelease,
} from "@pi-canopy/shared/settings/pi-panel";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type { HealthReport } from "../../port/harness";
import type { HostClient } from "../hosts/host-client";

/** A host that does not answer `host.stats` within this shows 0 bytes rather than stalling Settings. */
const STATS_TIMEOUT_MS = 2_000;

export async function piSettingsView(args: {
  readonly installed: boolean;
  readonly health: HealthReport;
  readonly smallModel: ModelRef | undefined;
  /** The saved lists. */
  readonly denyLists: Partial<DenyLists>;
  readonly release: ReleaseChoice;
  readonly hosts: readonly HostClient[];
}): Promise<HarnessSettingsView> {
  const { health, release, hosts } = args;
  const defaults = { interactive: denyList(TERMINAL_DENY_LIST), tree: denyList(NODE_DENY_LIST) };
  return {
    harness: "pi",
    installed: args.installed,
    health:
      health.kind === "available"
        ? { state: "ok", summary: "pi is ready." }
        : {
            state: args.installed ? "degraded" : "missing",
            summary: health.reason,
            fixHint: health.fixHint,
          },
    smallModel: args.smallModel ?? null,
    panel: {
      release: releaseView(release),
      testedRange: TESTED_PI_RANGE,
      cacheFix: cacheFix(release, hosts),
      hosts: await Promise.all(hosts.map(hostView)),
      denyLists: {
        interactive: args.denyLists.interactive ?? defaults.interactive,
        tree: args.denyLists.tree ?? defaults.tree,
      },
      defaultDenyLists: defaults,
    },
  };
}

function denyList(entries: readonly HostDenyEntry[]): DenyEntry[] {
  return entries.map((entry) => ({
    extension: entry.name,
    reason: entry.reason,
    origin: "default",
  }));
}

function releaseView(choice: ReleaseChoice): PiRelease {
  if (choice.source === "installed") return { source: "installed", version: choice.version };
  // `chosen` is the host's word for "the server picked bundled"; the server's own pick never says it.
  const reason = choice.reason === "chosen" ? "no-install" : choice.reason;
  return { source: "bundled", version: choice.version, reason, note: choice.note };
}

/**
 * What a host on the current release reported at hello. With no such host yet, the fix each
 * source gets when it applies: the bundled SDK carries the patch, an installed release the hook.
 */
function cacheFix(choice: ReleaseChoice, running: readonly HostClient[]): CacheFix {
  const current = running.find((host) => !host.draining && host.hello.pi.source === choice.source);
  if (current !== undefined && !current.hello.pi.extensionCachePatched) return "none";
  return choice.source === "bundled" ? "patch" : "hook";
}

async function hostView(host: HostClient): Promise<HostView> {
  const stats = await host.connection
    .request("host.stats", {}, { signal: AbortSignal.timeout(STATS_TIMEOUT_MS) })
    .catch(() => undefined);
  return {
    hostId: host.hostId,
    class: host.hostClass,
    pid: host.hello.pid,
    piVersion: host.hello.pi.version,
    state: host.draining ? "draining" : "running",
    sessions: host.sessionCount,
    rssBytes: stats?.rssBytes ?? 0,
    startedAt: Date.parse(host.record.startedAt),
  };
}
