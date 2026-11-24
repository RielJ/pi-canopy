import { getRouteApi } from "@tanstack/react-router";
import { TrackerPage } from "@/features/tracker/tracker-page";

const trackerRoute = getRouteApi("/app/p/$projectId/tracker");

/** `/p/$projectId/tracker` (W11.1). */
export function TrackerRoute() {
  const search = trackerRoute.useSearch();
  return <TrackerPage search={search} />;
}
