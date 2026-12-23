import {
  useGlobalSettings,
  useProjectSettings,
  useSetProjectSwitch,
} from "@/features/settings/queries";
import { TabStatus } from "@/features/settings/settings-form-status";
import { ExtensionsSection } from "@/features/settings/switches/extensions-section";
import { SkillsSection } from "@/features/settings/switches/skills-section";

/** pi's Skills step (PS-2): the project's switches and installs, saved as they change. */
export function PiSkillsStep({ projectId }: { projectId: string }) {
  return <SwitchStep projectId={projectId} kind="skills" />;
}

/** pi's Extensions step (PS-3). */
export function PiExtensionsStep({ projectId }: { projectId: string }) {
  return <SwitchStep projectId={projectId} kind="extensions" />;
}

function SwitchStep({ projectId, kind }: { projectId: string; kind: "skills" | "extensions" }) {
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
  const shared = { projectId, onSet: setSwitch.set, error: setSwitch.error };
  const own = settings.data.settings;
  return kind === "skills" ? (
    <SkillsSection {...shared} global={global.data?.settings.skills ?? {}} project={own.skills} />
  ) : (
    <ExtensionsSection
      {...shared}
      global={global.data?.settings.extensions ?? {}}
      project={own.extensions}
    />
  );
}
