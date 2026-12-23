import { AddProjectDialog } from "@/features/projects/add-project-dialog";
import { SettingsPage, type SettingsPageProps } from "@/features/settings/settings-page";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { SetupPrompt } from "./setup-prompt";

/**
 * The settings route body. `settings-route-page.tsx` renders this under `/p/$projectId/settings`
 * with the parsed params.
 *
 * After Remove it opens the most recently used other project, or Add project when none is left
 * (FR-P6).
 */
export function SettingsRouteView(props: SettingsPageProps) {
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const openProject = (projectId: string) =>
    void navigate({ to: "/p/$projectId", params: { projectId } });
  return (
    <>
      <SetupPrompt projectId={props.projectId} page="settings" />
      <SettingsPage
        {...props}
        onRemoved={(next) => {
          props.onRemoved?.(next);
          if (next === null) setAdding(true);
          else openProject(next);
        }}
      />
      <AddProjectDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={(id) => void navigate({ to: "/p/$projectId/setup", params: { projectId: id } })}
      />
    </>
  );
}
