import { AddProjectDialog } from "@/features/projects/add-project-dialog";
import { useWrongProjectRedirect } from "@/features/feature-roots/wrong-project-redirect";
import {
  pickStartProject,
  readLastProjectId,
  writeLastProjectId,
} from "@/features/projects/active-project";
import { useProjects, useTouchProject } from "@/features/projects/queries";
import { Button } from "@/components/ui/button";
import { getRouteApi, Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { RoutePending } from "./route-pending";

const projectRoute = getRouteApi("/app/p/$projectId");

/**
 * The target of `/` and every pre-LF path: the same path under the start project (FR-P4).
 * `/r/abc?view=list` becomes `/p/<id>/r/abc?view=list`.
 */
export function projectHref(projectId: string, pathname: string, searchStr: string): string {
  const rest = pathname === "/" ? "" : pathname;
  return `/p/${encodeURIComponent(projectId)}${rest}${searchStr}`;
}

/** `/` and legacy paths: redirect to the last project used here, or offer Add project. */
export function ProjectRedirect() {
  const projects = useProjects();
  const { pathname, searchStr } = useLocation();
  const navigate = useNavigate();
  const [addOpen, setAddOpen] = useState(true);
  // Set once the list loads empty. Add project lists the new project before the dialog closes, so
  // the redirect waits for it and opens the project's setup (F29, PS-1).
  const [firstRun, setFirstRun] = useState(false);
  if (!firstRun && projects.data?.length === 0) setFirstRun(true);
  const [addedId, setAddedId] = useState<string>();
  // An unknown path under `/p/` is not a legacy path: prefixing it again would never end.
  const legacy = !pathname.startsWith("/p/");
  const startId =
    projects.data === undefined || (firstRun && addOpen)
      ? undefined
      : pickStartProject(projects.data, readLastProjectId())?.id;
  const start = startId === undefined ? undefined : projectHref(startId, pathname, searchStr);
  const setup = addedId === undefined ? undefined : projectHref(addedId, "/setup", "");
  const target = legacy ? (setup ?? start) : undefined;

  useEffect(() => {
    // `navigate({ to })` needs a typed route; the legacy path is only known as text. `href` also
    // keeps the base path (`/demo/`), which `history.replace` would drop.
    if (target !== undefined) void navigate({ href: target, replace: true });
  }, [navigate, target]);

  if (!legacy) return <NotFound title="Page not found" />;
  if (projects.isPending || target !== undefined) return <RoutePending />;
  if (projects.isError) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <h1 className="page-title">Could not load projects</h1>
        <p role="alert" className="max-w-sm text-sm text-pretty break-words text-muted-foreground">
          {projects.error.message}
        </p>
        <Button onClick={() => void projects.refetch()}>Retry</Button>
      </div>
    );
  }

  // No project yet (F1 step 4): Add project is the only way forward.
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="page-title">Add your first project</h1>
      <p className="max-w-sm text-sm text-pretty text-muted-foreground">
        A project is a git repository on this machine. Every chat and build runs inside one.
      </p>
      <Button onClick={() => setAddOpen(true)}>Add project</Button>
      <AddProjectDialog open={addOpen} onOpenChange={setAddOpen} onAdded={setAddedId} />
    </div>
  );
}

/**
 * `/p/$projectId`: remembers the project as this device's last one and bumps its `lastUsedAt`
 * (FR-U4), then renders the page. An unknown id shows a way back instead of empty pages. A root
 * link waits until the root is known to belong here (AC-P1), so another project's root never shows
 * under this one.
 */
export function ProjectLayout() {
  const { projectId } = projectRoute.useParams();
  const projects = useProjects();
  const { mutate: touch } = useTouchProject();
  const rootBelongsHere = useWrongProjectRedirect(projectId);

  const known = projects.data?.some((project) => project.id === projectId);

  useEffect(() => {
    // Only a project that exists becomes the start project, so `/` never loops back here; a root
    // link that is moving to its own project does not count as a visit.
    if (known !== true || !rootBelongsHere) return;
    writeLastProjectId(projectId);
    touch(projectId);
  }, [known, rootBelongsHere, projectId, touch]);

  // Before Project not found: a root link under a removed project still moves to the root's own.
  if (!rootBelongsHere) return <RoutePending />;
  if (known === false) return <NotFound title="Project not found" />;
  return <Outlet />;
}

function NotFound({ title }: { title: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="page-title">{title}</h1>
      <p className="max-w-sm text-sm text-pretty text-muted-foreground">
        It was removed, or the link points to another server.
      </p>
      <Button asChild>
        <Link to="/">Open the last project</Link>
      </Button>
    </div>
  );
}
