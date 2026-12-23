import { TerminalPage } from "@/features/terminal/terminal-page";
import { getRouteApi } from "@tanstack/react-router";

const tabRoute = getRouteApi("/app/p/$projectId/terminal/$tabId");

/** `/terminal/$tabId`: one tab's chat. */
export function TerminalTabRoute() {
  const { projectId, tabId } = tabRoute.useParams();
  return <TerminalPage projectId={projectId} tabId={tabId} />;
}
