import { getRouteApi } from "@tanstack/react-router";
import { GraphView } from "@/features/graph/graph-view";
import { ImproveRedirect } from "@/features/improve/improve-redirect";

const allRootsRoute = getRouteApi("/app/p/$projectId/");
const rootDetailRoute = getRouteApi("/app/p/$projectId/r/$rootId");

/** Right-click on a card. M2's thread actions menu replaces this no-op. */
function onThreadActions(_threadId: string) {}

/**
 * The graph routes, in one chunk of their own. React Flow and ELK are imported only from here and
 * the graph feature, so they never reach the initial chunk or the chat view.
 */
export function GraphRoute() {
  const search = allRootsRoute.useSearch();
  return <GraphView search={search} onThreadActions={onThreadActions} />;
}

export function RootGraphRoute() {
  const { rootId } = rootDetailRoute.useParams();
  const search = rootDetailRoute.useSearch();
  return (
    <ImproveRedirect rootId={rootId}>
      <GraphView rootId={rootId} search={search} onThreadActions={onThreadActions} />
    </ImproveRedirect>
  );
}
