/** The settings store as the {@link SwitchSettings} that `settingsSwitches` reads and writes. */
import { ProjectSettingsViewSchema } from "@pi-canopy/shared/settings/project-settings";
import type { SettingsStore } from "@/features/settings/settings-store";
import type { SwitchSettings } from "./settings-switches";

export function storeSwitches(store: SettingsStore): SwitchSettings {
  return {
    projectSettings: async (id) => store.projectSettings(id),
    async putProjectSettings(id, settings) {
      const parsed = ProjectSettingsViewSchema.safeParse(settings);
      if (!parsed.success) return { kind: "invalid", message: parsed.error.message };
      return store.putProjectSettings({ id, settings: parsed.data }) === undefined
        ? { kind: "not_found", message: `No project ${id}` }
        : { kind: "ok" };
    },
    globalSettings: async () => store.globalSettings(),
    putGlobalSettings: async (settings) => store.putGlobalSettings(settings),
  };
}
