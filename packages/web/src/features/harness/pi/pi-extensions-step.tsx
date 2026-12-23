import {
  useGlobalSettings,
  useProjectSettings,
  useSetProjectSwitch,
} from "@/features/settings/queries";
import { TabStatus } from "@/features/settings/settings-form-status";
import { ExtensionsSection } from "@/features/settings/switches/extensions-section";

/**
 * pi's Extensions step (PS-3, PS-3a): the project's switches and installs, saved as they change.
 * One switched off is denied for this project's new sessions. Those that do not fit canopy are
 * offered to be switched off together (EX-3).
 */
export function PiExtensionsStep({ projectId }: { projectId: string }) {
  const settings = useProjectSettings(projectId);
  const global = useGlobalSettings();
  const setSwitch = useSetProjectSwitch(projectId);
  if (settings.data === undefined) {
    return (
      <TabStatus
        error={settings.isError ? settings.error : null}
        onRetry={() => void settings.refetch()}
      />
    );
  }
  return (
    <ExtensionsSection
      propose
      projectId={projectId}
      onSet={setSwitch.set}
      error={setSwitch.error}
      global={global.data?.settings.extensions ?? {}}
      project={settings.data.settings.extensions}
    />
  );
}
