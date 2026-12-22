/**
 * The installs feature's {@link InstallSwitches} over the projects service: a project target reads
 * and writes that project's `settings.skills` / `settings.extensions`, a global target the global
 * settings. A value of `undefined` deletes the key, so the item's default applies again.
 */
import type { InstallTarget } from "@pi-canopy/shared/installs/install";
import type {
  GlobalSettingsView as GlobalSettings,
  ProjectSettingsView as ProjectSettings,
  SkillMode,
} from "@pi-canopy/shared/settings/project-settings";
import type { InstallSwitches } from "../feature";

/** Why a project settings write failed. */
export type SwitchWriteFailure = {
  readonly kind: "not_found" | "invalid" | "conflict";
  readonly message: string;
};

/**
 * The settings reader and writer the switches use. Injected: the settings store (CP6) provides it;
 * the projects service of the old server satisfied it.
 */
export type SwitchSettings = {
  projectSettings(id: string): Promise<ProjectSettings | undefined>;
  putProjectSettings(
    id: string,
    settings: ProjectSettings,
  ): Promise<{ readonly kind: "ok" } | SwitchWriteFailure>;
  globalSettings(): Promise<GlobalSettings>;
  putGlobalSettings(settings: GlobalSettings): Promise<unknown>;
};

type Levels = Pick<GlobalSettings, "skills" | "extensions">;

/** `values` with `key` set to `value`, or removed when `value` is undefined. */
function withValue<V>(
  values: Readonly<Record<string, V>>,
  key: string,
  value: V | undefined,
): Record<string, V> {
  const { [key]: _old, ...rest } = values;
  return value === undefined ? rest : { ...rest, [key]: value };
}

/** `settings` with one skill mode or extension switch written. */
function withSwitch<S extends Levels>(settings: S, change: Change): S {
  return change.kind === "skills"
    ? { ...settings, skills: withValue(settings.skills, change.key, change.value) }
    : { ...settings, extensions: withValue(settings.extensions, change.key, change.value) };
}

type Change =
  | { readonly kind: "skills"; readonly key: string; readonly value: SkillMode | undefined }
  | { readonly kind: "extensions"; readonly key: string; readonly value: boolean | undefined };

/** `service` is a thunk: the settings store exists only after its feature's `routes`. */
export function settingsSwitches(service: () => SwitchSettings): InstallSwitches {
  async function levels(target: InstallTarget): Promise<Levels> {
    if (target.scope === "global") return service().globalSettings();
    const settings = await service().projectSettings(target.projectId);
    if (settings === undefined) throw new Error(`No such project: ${target.projectId}`);
    return settings;
  }

  async function write(target: InstallTarget, change: Change): Promise<void> {
    const current = (settings: Levels) => settings[change.kind][change.key];
    if (target.scope === "global") {
      const settings = await service().globalSettings();
      if (current(settings) === change.value) return;
      await service().putGlobalSettings(withSwitch(settings, change));
      return;
    }
    const settings = await service().projectSettings(target.projectId);
    if (settings === undefined) throw new Error(`No such project: ${target.projectId}`);
    if (current(settings) === change.value) return;
    const result = await service().putProjectSettings(
      target.projectId,
      withSwitch(settings, change),
    );
    if (result.kind !== "ok") throw new Error(result.message);
  }

  return {
    setSkill: ({ target, name, mode }) => write(target, { kind: "skills", key: name, value: mode }),
    setExtension: ({ target, id, enabled }) =>
      write(target, { kind: "extensions", key: id, value: enabled }),
    getExtension: async ({ target, id }) => {
      const settings = await levels(target);
      return settings.extensions[id];
    },
  };
}
