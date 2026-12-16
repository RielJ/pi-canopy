import {
  DEFAULT_EXTENSION_ENABLED,
  DEFAULT_SKILL_MODE,
  type SkillMode,
  type SkillModes,
  type Switches,
} from "@pi-canopy/shared/projects/settings";
import type { GlobalSettingsView } from "@pi-canopy/shared/contract/settings/project-settings";

/** Which level decides a skill mode or extension switch (FR-S2, FR-E2): the project wins. */
export type SwitchSource = "project" | "global" | "default";

export type SwitchKind = "skills" | "extensions";

export type SwitchState = { readonly enabled: boolean; readonly source: SwitchSource };

export type SkillState = { readonly mode: SkillMode; readonly source: SwitchSource };

/** One write: a skill mode or an extension switch. `undefined` removes the key. */
export type SwitchChange =
  | { readonly kind: "skills"; readonly name: string; readonly value: SkillMode | undefined }
  | { readonly kind: "extensions"; readonly name: string; readonly value: boolean | undefined };

/**
 * The effective extension switch for `name` and the level it comes from, as `isExtensionEnabled`
 * decides it. Pass no `project` for the Global tab.
 */
export function switchState({
  name,
  global,
  project,
}: {
  name: string;
  global: Switches;
  project?: Switches | undefined;
}): SwitchState {
  const own = project?.[name];
  if (own !== undefined) return { enabled: own, source: "project" };
  const inherited = global[name];
  if (inherited !== undefined) return { enabled: inherited, source: "global" };
  return { enabled: DEFAULT_EXTENSION_ENABLED, source: "default" };
}

/** The effective mode for skill `name` and the level it comes from, as `skillMode` decides it. */
export function skillState({
  name,
  global,
  project,
}: {
  name: string;
  global: SkillModes;
  project?: SkillModes | undefined;
}): SkillState {
  const own = project?.[name];
  if (own !== undefined) return { mode: own, source: "project" };
  const inherited = global[name];
  if (inherited !== undefined) return { mode: inherited, source: "global" };
  return { mode: DEFAULT_SKILL_MODE, source: "default" };
}

/** `values` with `name` set to `value`, or with its key removed when `value` is undefined. */
function withValue<V>(
  values: Readonly<Record<string, V>>,
  name: string,
  value: V | undefined,
): Record<string, V> {
  const { [name]: _old, ...rest } = values;
  return value === undefined ? rest : { ...rest, [name]: value };
}

/** `settings` (global or project) with one change written. */
export function withChange<S extends Pick<GlobalSettingsView, "skills" | "extensions">>(
  settings: S,
  change: SwitchChange,
): S {
  return change.kind === "skills"
    ? { ...settings, skills: withValue(settings.skills, change.name, change.value) }
    : { ...settings, extensions: withValue(settings.extensions, change.name, change.value) };
}

/** A short label for where an extension switch comes from, for the line under each row. */
export function sourceLabel(state: SwitchState): string {
  const onOff = state.enabled ? "on" : "off";
  switch (state.source) {
    case "project":
      return `Set ${onOff} for this project.`;
    case "global":
      return `Global setting: ${onOff}.`;
    case "default":
      return "Off by default.";
  }
}
