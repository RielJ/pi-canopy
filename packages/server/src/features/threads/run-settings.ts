import { type RunSettingsView, resolveRunSettings } from "@pi-canopy/shared/threads/run-settings";
import type { ProjectedThread, ThreadProjection } from "./views/projection";

export function effectiveSettings(
  projection: Pick<ThreadProjection, "thread">,
  thread: ProjectedThread,
  global: RunSettingsView,
): RunSettingsView {
  const root = projection.thread(thread.doc.rootId);
  return resolveRunSettings({ global, root: root?.doc.settings, thread: thread.doc.settings });
}
