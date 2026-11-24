import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import {
  DEFAULT_BUILD_CAP,
  ProjectSettingsSchema,
  type ProjectSettings,
} from "@pi-canopy/shared/projects/settings";
import { useState, type ReactNode } from "react";
import { ConfigEditor } from "./config-editor";
import { applyDraft, draftFromSettings, type GeneralDraft } from "./project-general";
import { ProjectGeneralFields } from "./project-general-fields";
import { useGlobalSettings, useProjectSettings, usePutProjectSettings } from "./queries";
import { PendingSection, SettingsSection } from "./settings-section";

/** The Project tab (FR-U3): General, Skills, Extensions, Project config and the danger zone. */
export function ProjectSettingsTab({
  projectId,
  focusConfig,
  dangerZone,
}: {
  projectId: string;
  focusConfig: boolean;
  dangerZone: ReactNode;
}) {
  const settings = useProjectSettings(projectId);
  const global = useGlobalSettings();
  const saveConfig = usePutProjectSettings(projectId);
  if (settings.data === undefined) {
    return <TabStatus error={settings.isError ? settings.error : null} />;
  }
  const current = settings.data.settings;
  // Remount the forms when the server's copy changes, so they show what was saved.
  const version = JSON.stringify(current);
  const buildCap = global.data?.settings.buildCap ?? DEFAULT_BUILD_CAP;
  return (
    <div className="flex flex-col">
      <SettingsSection title="General">
        <ProjectGeneralForm
          key={version}
          projectId={projectId}
          settings={current}
          buildCap={buildCap}
        />
      </SettingsSection>
      <PendingSection title="Skills" slot="project-skills" />
      <PendingSection title="Extensions" slot="project-extensions" />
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
        const result = applyDraft(settings, draft, buildCap);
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
      <Button type="submit" disabled={!dirty || saving} className="h-11 md:h-9">
        {saving ? <Spinner /> : null}
        {label}
      </Button>
    </div>
  );
}

export function TabStatus({ error }: { error: unknown }) {
  return (
    <div className="flex min-h-40 items-center justify-center text-sm text-muted-foreground">
      {error ? (
        <p role="alert" className="text-destructive">
          {errorMessage(error)}
        </p>
      ) : (
        <Spinner />
      )}
    </div>
  );
}
