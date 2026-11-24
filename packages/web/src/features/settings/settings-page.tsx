/** Stub: `lf-settings-web` replaces the body; keep the export name and props. */
export interface SettingsPageProps {
  projectId: string;
  tab: "project" | "global";
  section?: "config";
}

export function SettingsPage({ projectId, tab }: SettingsPageProps) {
  return (
    <div data-settings-stub={projectId} className="p-4 text-sm text-muted-foreground">
      Settings ({tab})
    </div>
  );
}
