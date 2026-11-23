import { getRouteApi } from "@tanstack/react-router";
import { GraphView } from "@/features/graph";

const rootDetailRoute = getRouteApi("/app/r/$rootId");

/** Right-click on a card. M2's thread actions menu replaces this no-op. */
function onThreadActions(_threadId: string) {}

/**
 * The graph routes, in one chunk of their own. React Flow and ELK are imported only from here and
 * the graph feature, so they never reach the initial chunk or the chat view.
 */
export function GraphRoute() {
  return <GraphView onThreadActions={onThreadActions} />;
}

export function RootGraphRoute() {
  const { rootId } = rootDetailRoute.useParams();
  return <GraphView rootId={rootId} onThreadActions={onThreadActions} />;
}
