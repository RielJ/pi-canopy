import { AddProjectDialog } from "@/features/projects/add-project-dialog";
import { SettingsPage, type SettingsPageProps } from "@/features/settings/settings-page";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

/**
 * The settings route body. `lf-shell-web` registers the route in `router.tsx` under
 * `/p/$projectId/settings` and renders this with the parsed params; `lf-settings-web` owns this file.
 *
 * After Remove it opens the most recently used other project, or Add project when none is left
 * (FR-P6). `/p/$projectId` is not in the typed route tree yet, so it navigates by `href`.
 */
export function SettingsRouteView(props: SettingsPageProps) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const openProject = (projectId: string) =>
    void router.navigate({ href: `/p/${encodeURIComponent(projectId)}` });
  return (
    <>
      <SettingsPage
        {...props}
        onRemoved={(next) => {
          props.onRemoved?.(next);
          if (next === null) setAdding(true);
          else openProject(next);
        }}
      />
      <AddProjectDialog open={adding} onOpenChange={setAdding} onAdded={openProject} />
    </>
  );
}
