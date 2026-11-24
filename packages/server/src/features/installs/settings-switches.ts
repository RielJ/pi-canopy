/**
 * The installs feature's {@link InstallSwitches} over the projects service: a project target reads
 * and writes that project's `settings.skills` / `settings.extensions`, a global target the global
 * settings. `enabled: undefined` deletes the key, so the item's default applies again.
 */
import type { InstallTarget } from "@pi-canopy/shared/installs/install";
import type {
  GlobalSettings,
  ProjectSettings,
  Switches,
} from "@pi-canopy/shared/projects/settings";
import type { ProjectResult } from "@/features/projects/project-service";
import type { InstallSwitches } from "./feature";

/** The part of `ProjectService` the switches use; the service itself satisfies it. */
export type SwitchSettings = {
  projectSettings(id: string): Promise<ProjectSettings | undefined>;
  putProjectSettings(
    id: string,
    settings: ProjectSettings,
  ): Promise<{ readonly kind: "ok" } | Exclude<ProjectResult, { kind: "ok" }>>;
  globalSettings(): Promise<GlobalSettings>;
  putGlobalSettings(settings: GlobalSettings): Promise<unknown>;
};

type SwitchKind = "skills" | "extensions";

function withSwitch(switches: Switches, key: string, enabled: boolean | undefined): Switches {
  const { [key]: _old, ...rest } = switches;
  return enabled === undefined ? rest : { ...rest, [key]: enabled };
}

/** `service` is a thunk: the projects service exists only after the projects feature's `routes`. */
export function settingsSwitches(service: () => SwitchSettings): InstallSwitches {
  async function read(target: InstallTarget, kind: SwitchKind): Promise<Switches> {
    if (target.scope === "global") return (await service().globalSettings())[kind];
    const settings = await service().projectSettings(target.projectId);
    if (settings === undefined) throw new Error(`No such project: ${target.projectId}`);
    return settings[kind];
  }

  async function write(input: {
    target: InstallTarget;
    kind: SwitchKind;
    key: string;
    enabled: boolean | undefined;
  }): Promise<void> {
    const { target, kind, key, enabled } = input;
    if (target.scope === "global") {
      const settings = await service().globalSettings();
      if (settings[kind][key] === enabled) return;
      await service().putGlobalSettings({
        ...settings,
        [kind]: withSwitch(settings[kind], key, enabled),
      });
      return;
    }
    const settings = await service().projectSettings(target.projectId);
    if (settings === undefined) throw new Error(`No such project: ${target.projectId}`);
    if (settings[kind][key] === enabled) return;
    const result = await service().putProjectSettings(target.projectId, {
      ...settings,
      [kind]: withSwitch(settings[kind], key, enabled),
    });
    if (result.kind !== "ok") throw new Error(result.message);
  }

  return {
    setSkill: ({ target, name, enabled }) => write({ target, kind: "skills", key: name, enabled }),
    setExtension: ({ target, id, enabled }) =>
      write({ target, kind: "extensions", key: id, enabled }),
    getExtension: async ({ target, id }) => (await read(target, "extensions"))[id],
  };
}
