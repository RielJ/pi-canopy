/** Ends the pi session of a Terminal tab on a host that outlived the last server. */
import { randomUUID } from "node:crypto";
import type { HostManager } from "./host-manager";

/**
 * A turn that still runs stops here. What it saved stays in the session file, which the session
 * that replaces the tab goes on with. Two processes must never write that file.
 */
export function createReleaseTab({
  hosts,
}: {
  hosts: () => Promise<HostManager>;
}): (tabId: string) => Promise<void> {
  return async (tabId) => {
    const sessionKey = `terminal:${tabId}`;
    const manager = await hosts();
    const host = manager.hostFor(sessionKey);
    if (host === undefined) return;
    await host.connection.request("session.close", { sessionKey, requestId: randomUUID() });
    manager.releaseSession(sessionKey);
  };
}
