/**
 * What Settings shows about the pi engine (option1-rewrite.md, slice 19): the release new hosts
 * load, whether the extension-cache fix applies, each running host, and the deny-lists.
 */
import type { ReleaseChoice } from "@pi-canopy/host/protocol/release";
import { TESTED_PI_RANGE } from "@pi-canopy/host/protocol/versions";
import type {
  CacheFix,
  EngineStatus,
  HostView,
  PiRelease,
} from "@pi-canopy/shared/engine/engine-status";
import type { HostClient } from "@/features/engine/hosts/host-client";
import type { HostManager } from "@/features/engine/hosts/host-manager";
import { defaultDenyList, type DenyListStore } from "./deny-list";

/** A host that does not answer `host.stats` within this shows 0 bytes rather than stalling Settings. */
const STATS_TIMEOUT_MS = 2_000;

export async function engineStatus({
  hosts,
  denyLists,
}: {
  hosts: HostManager;
  denyLists: DenyListStore;
}): Promise<EngineStatus> {
  const choice = hosts.release();
  const running = hosts.list();
  return {
    pi: releaseView(choice),
    testedRange: TESTED_PI_RANGE,
    cacheFix: cacheFix(choice, running),
    hosts: await Promise.all(running.map(hostView)),
    denyLists: denyLists.all(),
    defaultDenyLists: {
      interactive: defaultDenyList("interactive"),
      tree: defaultDenyList("tree"),
    },
  };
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
