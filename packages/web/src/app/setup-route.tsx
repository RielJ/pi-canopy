import { Button } from "@/components/ui/button";
import { PI_SETUP_STEPS } from "@/features/harness/pi/pi-setup-steps";
import { ProjectSetupPage } from "@/features/project-setup/setup-page";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";

const route = getRouteApi("/app/p/$projectId/setup");

/** `/p/$projectId/setup`: first-time project setup. Each harness brings its own steps' UI here. */
export function SetupRoute() {
  const { projectId } = route.useParams();
  const navigate = useNavigate();
  return (
    <ProjectSetupPage
      key={projectId}
      projectId={projectId}
      harnessSteps={PI_SETUP_STEPS}
      onLeave={() => void navigate({ to: "/p/$projectId", params: { projectId } })}
      summaryActions={
        <>
          <Button asChild className="h-11 md:h-9">
            <Link to="/p/$projectId" params={{ projectId }}>
              Start a tree
            </Link>
          </Button>
          <Button asChild variant="outline" className="h-11 md:h-9">
            <Link to="/p/$projectId/settings" params={{ projectId }}>
              Open project settings
            </Link>
          </Button>
        </>
      }
    />
  );
}
