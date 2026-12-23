import { NewSession } from "@/features/sessions/new-session";
import { SessionsHome } from "@/features/sessions/sessions-home";
import { SessionsLayout } from "@/features/sessions/sessions-layout";
import { getRouteApi, Outlet, useMatchRoute, useParams } from "@tanstack/react-router";

const route = getRouteApi("/app/p/$projectId/sessions");

/** Terminals, around its home, a new session, and every session's chat. */
export function SessionsRoute() {
  const { projectId } = route.useParams();
  const { threadId } = useParams({ strict: false });
  const matchRoute = useMatchRoute();
  const isNew = matchRoute({ to: "/p/$projectId/terminal/new" }) !== false;
  return (
    <SessionsLayout
      projectId={projectId}
      threadId={threadId}
      page={threadId !== undefined ? "thread" : isNew ? "new" : "home"}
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
