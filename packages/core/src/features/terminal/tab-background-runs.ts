/** The background runs of Terminal tabs, for the owner of the background-run routes. */
import { terminalThreadId } from "@pi-canopy/shared/terminal/terminal-tab";
import type { PiHarness } from "@/features/harness/pi/pi-harness";
import type { OtherBackgroundRuns } from "@/features/trees/sessions/background-sources";
import type { TerminalTabs } from "./terminal-tabs";

const PREFIX = terminalThreadId("");

export function createTabBackgroundRuns({
  tabs,
  background,
}: {
  /** Asked per call: the tabs open their store after the routes are wired. */
  tabs: () => Pick<TerminalTabs, "get">;
  background: ReturnType<PiHarness["terminalAccess"]>["background"];
}): OtherBackgroundRuns {
  const isTab = (threadId: string): boolean =>
    threadId.startsWith(PREFIX) && tabs().get(threadId.slice(PREFIX.length)) !== undefined;
  return {
    harness: (threadId) =>
      threadId.startsWith(PREFIX) ? tabs().get(threadId.slice(PREFIX.length))?.harness : undefined,
    runs: async (threadId) => (isTab(threadId) ? background.views(threadId) : undefined),
    memberFile: async ({ id, runId, key, file }) =>
      isTab(id) ? background.memberFile({ sessionKey: id, runId, key, file }) : undefined,
    memberTranscript: async ({ owner, runId, key }) =>
      isTab(owner) ? background.memberTranscript({ sessionKey: owner, runId, key }) : undefined,
  };
}
