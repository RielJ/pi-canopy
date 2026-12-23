import { Button } from "@/components/ui/button";
import { useProjectSetup, usePutProjectSetup } from "@/features/project-setup/queries";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";

/**
 * "Finish setting up": on Canopy for a project imported from the old store, until it is started or
 * dismissed (PS-7), and in Settings for as long as a setup is unfinished.
 */
export function SetupPrompt({
  projectId,
  page,
}: {
  projectId: string;
  page: "canopy" | "settings";
}) {
  const phase = useProjectSetup(projectId).data?.phase;
  const put = usePutProjectSetup(projectId);
  if (phase === undefined || phase === "done") return null;
  if (page === "canopy" && phase !== "imported") return null;
  return (
    <aside
      aria-label="Project setup"
      className={cn(
        "px-4 pt-4",
        page === "settings" && "mx-auto w-full max-w-3xl",
        page === "canopy" && "lg:px-6",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border bg-card px-4 py-3">
        <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5 text-sm">
          <p className="font-medium">Finish setting up this project</p>
          <p className="text-pretty text-muted-foreground">
            Pick its skills, check commands and what a new worktree needs.
          </p>
          {put.isError ? (
            <p role="alert" className="text-destructive">
              {errorMessage(put.error)}
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {phase === "imported" ? (
            <Button
              type="button"
              variant="ghost"
              className="h-11 md:h-9"
              disabled={put.isPending}
              onClick={() => put.mutate({ phase: "done" })}
            >
              Dismiss
            </Button>
          ) : null}
          <Button asChild variant="outline" className="h-11 md:h-9">
            <Link to="/p/$projectId/setup" params={{ projectId }}>
              Finish setup
            </Link>
          </Button>
        </div>
      </div>
    </aside>
  );
}
