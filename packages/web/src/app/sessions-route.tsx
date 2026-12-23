import { AllSessionsPage } from "@/features/sessions/all/all-sessions-page";
import { NewSession } from "@/features/sessions/new-session";
import { SessionsHome } from "@/features/sessions/sessions-home";
import { SessionsLayout } from "@/features/sessions/sessions-layout";
import { getRouteApi, Outlet, useMatchRoute, useParams } from "@tanstack/react-router";

const route = getRouteApi("/app/p/$projectId/sessions");
const allRoute = getRouteApi("/app/p/$projectId/sessions/terminal/all");

/** Terminals, around its home, All sessions, a new session, and every session's chat. */
export function SessionsRoute() {
  const { projectId } = route.useParams();
  const { threadId } = useParams({ strict: false });
  const matchRoute = useMatchRoute();
  const isNew = matchRoute({ to: "/p/$projectId/terminal/new" }) !== false;
  const isAll = matchRoute({ to: "/p/$projectId/terminal/all" }) !== false;
  return (
    <SessionsLayout
      projectId={projectId}
      threadId={threadId}
      page={threadId !== undefined ? "thread" : isNew ? "new" : isAll ? "all" : "home"}
    >
      <Outlet />
    </SessionsLayout>
  );
}

export function SessionsHomeRoute() {
  const { projectId } = route.useParams();
  return <SessionsHome projectId={projectId} />;
}

export function NewSessionRoute() {
  return <NewSession />;
}

export function AllSessionsRoute() {
  const { projectId } = route.useParams();
  return <AllSessionsPage projectId={projectId} search={allRoute.useSearch()} />;
}
