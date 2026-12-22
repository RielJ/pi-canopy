import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  applyDraft,
  draftFromSettings,
  type GeneralDraft,
} from "@/features/settings/project-general";
import { ProjectGeneralFields } from "@/features/settings/project-general-fields";
import {
  useGlobalSettings,
  useProjectSettings,
  usePutProjectSettings,
} from "@/features/settings/queries";
import { errorMessage } from "@/lib/api/errors";
import {
  DEFAULT_BUILD_CAP,
  type ProjectSettingsView,
} from "@pi-canopy/shared/settings/project-settings";
import type { ProjectView } from "@pi-canopy/shared/projects/project";
import { useState } from "react";

/**
 * Setup after the project is added (F1 step 3): the General fields, defaulted by the server to the
 * folder name and current branch. Skip keeps those defaults.
 */
export function AddProjectSetup({ project, onDone }: { project: ProjectView; onDone: () => void }) {
  const settings = useProjectSettings(project.id);
  const global = useGlobalSettings();
  if (settings.data === undefined) {
    return (
      <div className="flex min-h-40 items-center justify-center text-sm text-muted-foreground">
        {settings.isError ? (
          <p role="alert" className="text-destructive">
            {errorMessage(settings.error)}
          </p>
        ) : (
          <Spinner />
        )}
      </div>
    );
  }
  return (
    <SetupForm
      projectId={project.id}
      settings={settings.data.settings}
      buildCap={global.data?.settings.buildCap ?? DEFAULT_BUILD_CAP}
      onDone={onDone}
    />
  );
}

function SetupForm({
  projectId,
  settings,
  buildCap,
  onDone,
}: {
  projectId: string;
  settings: ProjectSettingsView;
  buildCap: number;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState<GeneralDraft>(() => draftFromSettings(settings));
  const [errors, setErrors] = useState<Partial<Record<keyof GeneralDraft, string>>>({});
  const save = usePutProjectSettings(projectId);
  const submit = () => {
    const result = applyDraft(settings, draft);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    save.mutate(result.settings, { onSuccess: onDone });
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="flex flex-col gap-5"
      noValidate
    >
      <ProjectGeneralFields
        projectId={projectId}
        draft={draft}
        onChange={setDraft}
        errors={errors}
        buildCap={buildCap}
      />
      <section
        aria-labelledby={`${projectId}-later`}
        className="rounded-lg border border-dashed p-3"
      >
        <h3 id={`${projectId}-later`} className="text-sm font-medium">
          Skills and extensions
        </h3>
        <p className="text-sm text-muted-foreground">Configure later in Settings.</p>
      </section>
      {save.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(save.error)}
        </p>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone} className="h-11 md:h-9">
          Skip
        </Button>
        <Button type="submit" disabled={save.isPending} className="h-11 md:h-9">
          {save.isPending ? <Spinner /> : null}
          Save
        </Button>
      </div>
    </form>
  );
}
