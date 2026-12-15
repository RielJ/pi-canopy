import { TerminalPage } from "@/features/terminal/terminal-page";
import { getRouteApi } from "@tanstack/react-router";

const listRoute = getRouteApi("/app/p/$projectId/terminal");
const tabRoute = getRouteApi("/app/p/$projectId/terminal/$tabId");

/** `/terminal`: opens the most recent tab, or offers a new one. */
export function TerminalRoute() {
  const { projectId } = listRoute.useParams();
  return <TerminalPage projectId={projectId} />;
}

/** `/terminal/$tabId`: one tab's chat. */
export function TerminalTabRoute() {
  const { projectId, tabId } = tabRoute.useParams();
  return <TerminalPage projectId={projectId} tabId={tabId} />;
}
