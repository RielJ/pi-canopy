import {
  type ModelRef,
  type RunSettingsView,
  resolveRunSettings,
} from "@pi-canopy/shared/threads/run-settings";
import { threadRole } from "@pi-canopy/shared/threads/thread-role";
import { type RoleModels, roleModel } from "./role-model";
import type { ProjectedThread } from "./views/projection";

/**
 * The level under a root's overrides, per project (F49): the project's `defaultModel`, else the
 * canopy global `defaultModel`, else the pi CLI default, with the other global run settings.
 * `projectId` is undefined for a pre-LF root with no project.
 */
export type RunSettingsDefaults = {
  (projectId: string | undefined): RunSettingsView;
  /** K9: the configured model per role size in a feature tree. Absent: no role level. */
  readonly roleModels?: () => RoleModels | undefined;
};

/**
 * A synchronous reader of the project and global default models (F49). The projects feature's
 * settings snapshot implements it; a settings save resolves only once the snapshot shows it.
 */
export type DefaultModels = {
  /** The project's default, else the global default; undefined when neither is set. */
  model(projectId: string | undefined): ModelRef | undefined;
};

/** `base` with its model replaced by `defaults`' model for the project, when there is one. */
export function runSettingsDefaults({
  base,
  defaultModels,
  roleModels,
}: {
  /** The global run settings; its model is the pi CLI default. */
  base: () => RunSettingsView;
  defaultModels: DefaultModels | undefined;
  roleModels?: () => RoleModels | undefined;
}): RunSettingsDefaults {
  const level = (projectId: string | undefined) => {
    const global = base();
    const model = defaultModels?.model(projectId);
    return model === undefined ? global : { ...global, model };
  };
  return roleModels === undefined ? level : Object.assign(level, { roleModels });
}

/**
 * Each field: the thread's override, else its root's, else its project's defaults. In a feature
 * tree the model has one more level (K9): the thread's own model, else its role's configured
 * model, else the root's and the project's.
 */
export function effectiveSettings(
  projection: { thread(id: string): Pick<ProjectedThread, "doc"> | undefined },
  thread: Pick<ProjectedThread, "doc">,
  defaults: RunSettingsDefaults,
): RunSettingsView {
  const root = projection.thread(thread.doc.rootId);
  const byRole = roleModel({
    role: threadRole(thread.doc, (id) => projection.thread(id)?.doc),
    modelTier: thread.doc.modelTier,
    models: defaults.roleModels?.(),
  });
  const rootSettings =
    byRole === undefined ? root?.doc.settings : { ...root?.doc.settings, model: byRole };
  return resolveRunSettings({
    global: defaults(root?.doc.projectId),
    root: rootSettings,
    thread: thread.doc.settings,
  });
}
