import { getRouteApi } from "@tanstack/react-router";
import { PlaceholderPanel } from "./placeholder-panel";

const rootDetailRoute = getRouteApi("/app/r/$rootId");

/**
 * The graph routes, in one chunk of their own. M3 puts React Flow and ELK here, so they never
 * reach the initial chunk or the chat view.
 */
export function GraphRoute() {
  return (
    <PlaceholderPanel title="Graph" milestone="M3">
      The root and its branches as a graph land in M3. Open the chat list for now.
    </PlaceholderPanel>
  );
}

export function RootGraphRoute() {
  const { rootId } = rootDetailRoute.useParams();
  return (
    <PlaceholderPanel title="Root graph" milestone="M3">
      The graph for root <code className="font-mono text-foreground">{rootId}</code> lands in M3.
    </PlaceholderPanel>
  );
}
