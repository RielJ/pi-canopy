import { Button } from "@/components/ui/button";
import { ResponsivePanel, usePanelState } from "@/components/ui/responsive-panel";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type { ProjectView } from "@pi-canopy/shared/projects/project";
import { useState } from "react";
import { useLocateProject } from "./add-project-queries";
import { FsBrowser, useFsSelection } from "./fs-browser";

/** For a project whose folder is gone: picks where it is now. */
export function LocateProjectButton({ project }: { project: ProjectView }) {
  const panel = usePanelState();
  return (
    <>
      <Button onClick={(event) => panel.openFrom(event.currentTarget)}>Locate</Button>
      <ResponsivePanel
        panel={panel}
        title={`Locate ${project.name}`}
        description={`It was at ${project.path}. Pick where the repository is now; its trees, sessions and shells follow.`}
      >
        <LocateStep project={project} onDone={() => panel.setOpen(false)} />
      </ResponsivePanel>
    </>
  );
}

function LocateStep({ project, onDone }: { project: ProjectView; onDone: () => void }) {
  // A moved folder mostly keeps its name, so the search starts with it.
  const [query, setQuery] = useState(() => project.path.split("/").at(-1) ?? "");
  const selection = useFsSelection(query);
  const locate = useLocateProject(project.id);
  const { path, status } = selection;
  const canLocate = path !== null && (status === "git" || status === "unknown");

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (canLocate && !locate.isPending) locate.mutate(path, { onSuccess: onDone });
      }}
    >
      <FsBrowser
        query={query}
        onQueryChange={(next) => {
          setQuery(next);
          locate.reset();
        }}
        selection={selection}
        initHint={false}
      />
      {locate.error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(locate.error)}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone} className="h-11 md:h-9">
          Cancel
        </Button>
        <Button type="submit" disabled={!canLocate || locate.isPending} className="h-11 md:h-9">
          {locate.isPending ? <Spinner /> : null}
          Use this folder
        </Button>
      </div>
    </form>
  );
}
