import { Button } from "@/components/ui/button";
import { ResponsivePanel } from "@/components/ui/responsive-panel";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type { ProjectView } from "@pi-canopy/shared/projects/project";
import { useRef, useState } from "react";
import { useAddProject } from "./add-project-queries";
import { FsBrowser, useFsSelection } from "./fs-browser";
import { useGitInit } from "./fs-browser-queries";

export interface AddProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The dialog has closed; the caller opens the new project's setup page (PS-1). */
  onAdded: (projectId: string) => void;
}

/**
 * ⋯ → Add project (F1 steps 1–3). Pick a git repo by path or in the folder browser, or git init an
 * empty or missing folder. A dialog on desktop, a bottom sheet on a phone.
 */
export function AddProjectDialog({ open, onOpenChange, onAdded }: AddProjectDialogProps) {
  const returnTo = useRef<HTMLElement | null>(null);
  // Remount the step each time the dialog opens, so it starts empty.
  const [session, setSession] = useState(0);
  const setOpen = (next: boolean) => {
    if (!next) setSession((value) => value + 1);
    onOpenChange(next);
  };
  return (
    <ResponsivePanel
      panel={{ open, setOpen, returnTo }}
      title="Add project"
      description="Pick a git repository, or an empty folder to run git init in."
    >
      <PickStep
        key={session}
        onAdded={(project) => {
          setOpen(false);
          onAdded(project.id);
        }}
        onCancel={() => setOpen(false)}
      />
    </ResponsivePanel>
  );
}

function PickStep({
  onAdded,
  onCancel,
}: {
  onAdded: (project: ProjectView) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const selection = useFsSelection(query);
  const add = useAddProject();
  const gitInit = useGitInit();
  const path = selection.path;
  const canInit = selection.status === "empty" || selection.status === "missing";
  const canAdd = selection.status === "git" || selection.status === "unknown";
  const busy = add.isPending || gitInit.isPending;
  const failure = gitInit.error ?? add.error;

  const addPath = (target: string) =>
    add.mutate({ path: target }, { onSuccess: (r) => onAdded(r.project) });
  const changeQuery = (next: string) => {
    setQuery(next);
    add.reset();
    gitInit.reset();
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (path === null || busy) return;
        if (canAdd) addPath(path);
        else if (canInit) gitInit.mutate(path, { onSuccess: ({ entry }) => addPath(entry.path) });
      }}
    >
      <FsBrowser query={query} onQueryChange={changeQuery} selection={selection} />
      {failure === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(failure)}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onCancel} className="h-11 md:h-9">
          Cancel
        </Button>
        {canInit ? (
          <Button type="submit" disabled={busy} className="h-11 md:h-9">
            {busy ? <Spinner /> : null}
            {selection.status === "missing" ? "Create, git init and add" : "git init and add"}
          </Button>
        ) : (
          <Button type="submit" disabled={!canAdd || busy} className="h-11 md:h-9">
            {busy ? <Spinner /> : null}
            Add project
          </Button>
        )}
      </div>
    </form>
  );
}
