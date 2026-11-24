import {
  DEFAULT_EXTENSION_ENABLED,
  DEFAULT_SKILL_ENABLED,
  type Switches,
} from "@pi-canopy/shared/projects/settings";

/** Which level decides a skill or extension switch (FR-S2, FR-E2): the project wins over global. */
export type SwitchSource = "project" | "global" | "default";

export type SwitchKind = "skills" | "extensions";

export type SwitchState = { readonly enabled: boolean; readonly source: SwitchSource };

/**
 * The effective switch for `name` and the level it comes from, as `isSkillEnabled` and
 * `isExtensionEnabled` decide it. Pass no `project` for the Global tab.
 */
export function switchState({
  kind,
  name,
  global,
  project,
}: {
  kind: SwitchKind;
  name: string;
  global: Switches;
  project?: Switches | undefined;
}): SwitchState {
  const own = project?.[name];
  if (own !== undefined) return { enabled: own, source: "project" };
  const inherited = global[name];
  if (inherited !== undefined) return { enabled: inherited, source: "global" };
  return {
    enabled: kind === "skills" ? DEFAULT_SKILL_ENABLED : DEFAULT_EXTENSION_ENABLED,
    source: "default",
  };
}

/** `switches` with `name` set to `value`, or with its key removed when `value` is undefined. */
export function withSwitch(switches: Switches, name: string, value: boolean | undefined): Switches {
  const { [name]: _old, ...rest } = switches;
  return value === undefined ? rest : { ...rest, [name]: value };
}

/** A short label for where a switch comes from, for the line under each row. */
export function sourceLabel(state: SwitchState, kind: SwitchKind): string {
  const onOff = state.enabled ? "on" : "off";
  switch (state.source) {
    case "project":
      return `Set ${onOff} for this project.`;
    case "global":
      return `Global setting: ${onOff}.`;
    case "default":
      return kind === "skills" ? "On by default." : "Off by default.";
  }
}
