import { TrackerPage } from "@/features/tracker/tracker-page";
import { getRouteApi } from "@tanstack/react-router";

const route = getRouteApi("/app/p/$projectId/tracker");

/** The Tracker, in its own chunk: the task sheet renders markdown with Shiki. */
export function TrackerRoute() {
  const { projectId } = route.useParams();
  return <TrackerPage projectId={projectId} search={route.useSearch()} />;
}
