import {
  type ModelRef,
  type RunSettingsView,
  resolveRunSettings,
} from "@pi-canopy/shared/threads/run-settings";
import type { ProjectedThread, ThreadProjection } from "./views/projection";

/**
 * The level under a root's overrides, per project (F49): the project's `defaultModel`, else the
 * canopy global `defaultModel`, else the pi CLI default, with the other global run settings.
 * `projectId` is undefined for a pre-LF root with no project.
 */
export type RunSettingsDefaults = (projectId: string | undefined) => RunSettingsView;

/**
 * A synchronous reader of the project and global default models (F49). The settings live in files
 * read asynchronously, so a reader keeps a snapshot; `settled` resolves once the snapshot reflects
 * every settings change seen so far. Async callers await it before they read.
 */
export type DefaultModels = {
  /** The project's default, else the global default; undefined when neither is set. */
  model(projectId: string | undefined): ModelRef | undefined;
  settled(): Promise<void>;
};

/** `base` with its model replaced by `defaults`' model for the project, when there is one. */
export function runSettingsDefaults({
  base,
  defaultModels,
}: {
  /** The global run settings; its model is the pi CLI default. */
  base: () => RunSettingsView;
  defaultModels: DefaultModels | undefined;
}): RunSettingsDefaults {
  return (projectId) => {
    const global = base();
    const model = defaultModels?.model(projectId);
    return model === undefined ? global : { ...global, model };
  };
}

/** Each field: the thread's override, else its root's, else its project's defaults. */
export function effectiveSettings(
  projection: Pick<ThreadProjection, "thread">,
  thread: ProjectedThread,
  defaults: RunSettingsDefaults,
): RunSettingsView {
  const root = projection.thread(thread.doc.rootId);
  return resolveRunSettings({
    global: defaults(root?.doc.projectId),
    root: root?.doc.settings,
    thread: thread.doc.settings,
  });
}
