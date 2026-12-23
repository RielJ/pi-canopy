import { OldTabLink } from "@/features/sessions/old-tab-link";
import { getRouteApi } from "@tanstack/react-router";

const tabRoute = getRouteApi("/app/p/$projectId/terminal/$tabId");

/** `/terminal/$tabId`: where a Terminal tab was before tabs became sessions. */
export function TerminalTabRoute() {
  return <OldTabLink {...tabRoute.useParams()} />;
}
