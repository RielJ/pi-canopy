import { SettingsPage, type SettingsPageProps } from "@/features/settings/settings-page";

/**
 * The settings route body. `lf-shell-web` registers the route in `router.tsx` under
 * `/p/$projectId/settings` and renders this with the parsed params; `lf-settings-web` owns this file.
 */
export function SettingsRouteView(props: SettingsPageProps) {
  return <SettingsPage {...props} />;
}
