import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import {
  DEFAULT_BUILD_CAP,
  ProjectSettingsSchema,
  type ProjectSettings,
} from "@pi-canopy/shared/projects/settings";
import { useState, type ReactNode } from "react";
import { AllowedCommandsSection } from "./allowed-commands-section";
import { ConfigEditor } from "./config-editor";
import { RestartBanner } from "./installs/restart/restart-banner";
import { applyDraft, draftFromSettings, type GeneralDraft } from "./project-general";
import { ProjectGeneralFields } from "./project-general-fields";
import {
  useGlobalSettings,
  useProjectSettings,
  usePutProjectSettings,
  useSetProjectSwitch,
} from "./queries";
import { SettingsSection } from "./settings-section";
import { ExtensionsSection } from "./switches/extensions-section";
import { SkillsSection } from "./switches/skills-section";

/**
 * The Project tab (FR-U3): General, Skills, Extensions, Allowed commands, Project config and the
 * danger zone.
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
  // runCommands is left out too: saving a command from an approval card keeps an unsaved draft.
  const { skills, extensions, runCommands: _runCommands, ...general } = current;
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
      <SettingsSection
        id="config"
        title="Project config"
        description="The whole project settings file as JSON. It is checked before it is saved."
      >
        <ConfigEditor
          key={version}
          label="Project config JSON"
          schema={ProjectSettingsSchema}
          value={current}
          onSave={(value) => saveConfig.mutate(value)}
          saving={saveConfig.isPending}
          saveError={saveConfig.error}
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
  settings: ProjectSettings;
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
      <ProjectGeneralFields draft={draft} onChange={setDraft} errors={errors} buildCap={buildCap} />
      <SaveRow dirty={dirty} saving={save.isPending} error={save.error} label="Save" />
    </form>
  );
}

export function SaveRow({
  dirty,
  saving,
  error,
  label,
}: {
  dirty: boolean;
  saving: boolean;
  error: unknown;
  label: string;
}) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
      {error ? (
        <p role="alert" className="text-sm text-destructive sm:mr-auto">
          {errorMessage(error)}
        </p>
      ) : null}
      {/* Filled only with changes to save, so a clean form never shows a dimmed primary. */}
      <Button
        type="submit"
        variant={dirty ? "default" : "secondary"}
        disabled={!dirty || saving}
        className="h-11 md:h-9"
      >
        {saving ? <Spinner /> : null}
        {label}
      </Button>
    </div>
  );
}

/** A tab whose settings are loading, or failed to load with Retry. */
export function TabStatus({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
      {error ? (
        <>
          <p role="alert" className="text-center wrap-break-word text-destructive">
            {errorMessage(error)}
          </p>
          <Button type="button" variant="outline" className="h-11 md:h-8" onClick={onRetry}>
            Retry
          </Button>
        </>
      ) : (
        <Spinner />
      )}
    </div>
  );
}
