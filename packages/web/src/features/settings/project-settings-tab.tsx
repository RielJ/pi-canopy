import {
  CheckCommandsSection,
  DefaultHarnessSection,
  WorktreeSetupSection,
} from "@/features/project-setup/settings-sections";
import {
  DEFAULT_BUILD_CAP,
  ProjectSettingsViewSchema,
  type ProjectSettingsView,
} from "@pi-canopy/shared/settings/project-settings";
import { useState, type ReactNode } from "react";
import { AllowedCommandsSection, AllowedFoldersSection } from "./allowed-commands-section";
import { ConfigEditor } from "./config-editor";
import { RestartBanner } from "./installs/restart/restart-banner";
import { applyDraft, draftFromSettings, type GeneralDraft } from "./project-general";
import { ProjectGeneralFields } from "./project-general-fields";
import { ProjectChecksSection } from "./project-checks-section";
import { PreviewsSection } from "./previews-section";
import {
  useGlobalSettings,
  useProjectSettings,
  usePutProjectSettings,
  useSetProjectSwitch,
} from "./queries";
import { SettingsSection } from "./settings-section";
import { SaveRow, TabStatus } from "./settings-form-status";
import { ExtensionsSection } from "./switches/extensions-section";
import { SkillsSection } from "./switches/skills-section";

/**
 * The Project tab (FR-U3): General, what project setup saved (PS-6), Skills, Extensions, Allowed
 * commands and folders, Project config and the danger zone.
 */
export function ProjectSettingsTab({
  projectId,
  projectPath,
  focusConfig,
  dangerZone,
}: {
  projectId: string;
  /** The project's folder, shown as quiet meta under the General heading. */
  projectPath?: string;
  focusConfig: boolean;
  dangerZone: ReactNode;
}) {
  const settings = useProjectSettings(projectId);
  const global = useGlobalSettings();
  const saveConfig = usePutProjectSettings(projectId);
  const setSwitch = useSetProjectSwitch(projectId);
  if (settings.data === undefined) {
    return (
      <TabStatus
        error={settings.isError ? settings.error : null}
        onRetry={() => void settings.refetch()}
      />
    );
  }
  const current = settings.data.settings;
  // Remount the forms when the server's copy changes, so they show what was saved. A switch flip
  // leaves the General form alone, so it keeps an unsaved draft.
  const version = JSON.stringify(current);
  // The settings with a section of their own are left out too: saving one keeps an unsaved General
  // draft.
  const {
    skills,
    extensions,
    runCommands: _runCommands,
    readFolders: _readFolders,
    previews: _previews,
    harness: _harness,
    checkCommands: _checkCommands,
    worktreeSetup: _worktreeSetup,
    ...general
  } = current;
  const generalVersion = JSON.stringify(general);
  const buildCap = global.data?.settings.buildCap ?? DEFAULT_BUILD_CAP;
  const globalSwitches = global.data?.settings;
  return (
    <div className="flex flex-col">
      <RestartBanner projectId={projectId} />
      <SettingsSection
        title="General"
        description={
          projectPath === undefined ? undefined : (
            <span className="block truncate font-mono text-xs" title={projectPath}>
              {projectPath}
            </span>
          )
        }
      >
        <ProjectGeneralForm
          key={generalVersion}
          projectId={projectId}
          settings={current}
          buildCap={buildCap}
        />
      </SettingsSection>
      <DefaultHarnessSection projectId={projectId} harness={current.harness} />
      <SkillsSection
        projectId={projectId}
        global={globalSwitches?.skills ?? {}}
        project={skills}
        onSet={setSwitch.set}
        error={setSwitch.error}
      />
      <ExtensionsSection
        projectId={projectId}
        global={globalSwitches?.extensions ?? {}}
        project={extensions}
        onSet={setSwitch.set}
        error={setSwitch.error}
      />
      <AllowedCommandsSection projectId={projectId} settings={current} />
      <AllowedFoldersSection projectId={projectId} settings={current} />
      <PreviewsSection projectId={projectId} settings={current} />
      <CheckCommandsSection projectId={projectId} checks={current.checkCommands} />
      <WorktreeSetupSection projectId={projectId} worktree={current.worktreeSetup} />
      <ProjectChecksSection projectId={projectId} />
      <SettingsSection
        id="config"
        title="Project config"
        description="The whole project settings file as JSON. It is checked before it is saved."
      >
        <ConfigEditor
          key={version}
          label="Project config JSON"
          schema={ProjectSettingsViewSchema}
          value={current}
          onSave={(value) => saveConfig.mutate(value)}
          saving={saveConfig.isPending}
          saveError={saveConfig.error}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the user followed a link to the config editor.
          autoFocus={focusConfig}
        />
      </SettingsSection>
      {dangerZone}
    </div>
  );
}

function ProjectGeneralForm({
  projectId,
  settings,
  buildCap,
}: {
  projectId: string;
  settings: ProjectSettingsView;
  buildCap: number;
}) {
  const save = usePutProjectSettings(projectId);
  const initial = draftFromSettings(settings);
  const [draft, setDraft] = useState<GeneralDraft>(initial);
  const [errors, setErrors] = useState<Partial<Record<keyof GeneralDraft, string>>>({});
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const result = applyDraft(settings, draft);
        if (!result.ok) {
          setErrors(result.errors);
          return;
        }
        setErrors({});
        save.mutate(result.settings);
      }}
    >
      <ProjectGeneralFields
        projectId={projectId}
        draft={draft}
        onChange={setDraft}
        errors={errors}
        buildCap={buildCap}
      />
      <SaveRow dirty={dirty} saving={save.isPending} error={save.error} label="Save" />
    </form>
  );
}
