/**
 * Effective run settings (W10.3) over the projection: a thread's `settings` override, else its
 * HEAD's (the root level), else the global value (spec §5, §12.3).
 */
import { type RunSettingsView, resolveRunSettings } from "@pi-canopy/shared";
import type { ProjectedThread, ThreadProjection } from "./projection";

export function effectiveSettings(
  projection: Pick<ThreadProjection, "thread">,
  thread: ProjectedThread,
  global: RunSettingsView,
): RunSettingsView {
  const root = projection.thread(thread.doc.rootId);
  return resolveRunSettings({ global, root: root?.doc.settings, thread: thread.doc.settings });
}
