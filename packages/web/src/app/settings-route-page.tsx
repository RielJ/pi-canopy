import { getRouteApi } from "@tanstack/react-router";
import { SettingsRouteView } from "./settings-route";

const route = getRouteApi("/app/p/$projectId/settings");

/** `/p/$projectId/settings`: parses the params for the settings view (owned by `lf-settings-web`). */
export function SettingsRoutePage() {
  const { projectId } = route.useParams();
  const { tab, section } = route.useSearch();
  return <SettingsRouteView projectId={projectId} tab={tab ?? "project"} section={section} />;
}
