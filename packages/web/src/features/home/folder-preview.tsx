import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useAddProject } from "@/features/projects/add-project-queries";
import { useBrowseFs, useFolderFacts, useGitInit } from "@/features/projects/fs-browser-queries";
import { errorMessage } from "@/lib/api/errors";
import type { FsEntry } from "@pi-canopy/shared/projects/project";
import { useNavigate } from "@tanstack/react-router";
import { shortPath } from "./home-rows";
import { FolderFactList, PreviewFrame } from "./preview-parts";

/** Adds a folder as a project, then opens its setup page or a new session in it. */
export function useAddFolder() {
  const add = useAddProject();
  const gitInit = useGitInit();
  const navigate = useNavigate();
  return {
    isPending: add.isPending || gitInit.isPending,
    error: gitInit.error ?? add.error,
    async add(entry: FsEntry, then: "setup" | "session") {
      try {
        if (!entry.isGit) await gitInit.mutateAsync(entry.path);
        const { project } = await add.mutateAsync({ path: entry.path });
        await navigate({
          to: then === "setup" ? "/p/$projectId/setup" : "/p/$projectId/terminal/new",
          params: { projectId: project.id },
        });
      } catch {
        // The mutation keeps the error; the preview shows it.
      }
    },
  };
}

/** A folder on disk that is not a project yet. */
export function FolderPreview({
  entry,
  now,
  home,
  adding,
  onLookInside,
}: {
  entry: FsEntry;
  now: number;
  home: string | undefined;
  adding: ReturnType<typeof useAddFolder>;
  onLookInside: () => void;
}) {
  const facts = useFolderFacts(entry.path);
  const inside = useBrowseFs(entry.path, { enabled: !entry.isGit });
  const isEmpty = !entry.isGit && !inside.isPlaceholderData && inside.data?.entries.length === 0;
  const canAdd = entry.isGit || isEmpty;
  const failure = adding.error ?? facts.error;

  return (
    <PreviewFrame
      title={entry.name}
      place={shortPath(entry.path, home)}
      actions={
        <>
          {canAdd ? (
            <>
              <Button disabled={adding.isPending} onClick={() => void adding.add(entry, "setup")}>
                {adding.isPending ? <Spinner /> : null}
                {entry.isGit ? "Add project" : "Run git init and add"}
              </Button>
              <Button
                variant="outline"
                disabled={adding.isPending}
                onClick={() => void adding.add(entry, "session")}
              >
                Add and start a session
              </Button>
            </>
          ) : (
            <Button onClick={onLookInside}>Look inside</Button>
          )}
        </>
      }
    >
      {facts.data === undefined ? null : (
        <FolderFactList facts={facts.data} now={now} withSetup={canAdd} />
      )}
      <p className="text-[13px] text-pretty text-muted-foreground">
        {entry.isGit
          ? "Adding it changes nothing in the folder."
          : isEmpty
            ? "A project needs a git repository. This folder has no folders in it, so one can start here."
            : "Not a git repository. Look for one inside it."}
      </p>
      {failure === null ? null : (
        <p role="alert" className="text-[13px] wrap-anywhere text-destructive">
          {errorMessage(failure)}
        </p>
      )}
    </PreviewFrame>
  );
}
