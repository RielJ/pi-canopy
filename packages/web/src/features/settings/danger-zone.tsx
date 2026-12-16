import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { busyLiveThreads, errorMessage } from "@/lib/api/errors";
import type { LiveThreadRef, ProjectView } from "@pi-canopy/shared/contract/projects/project";
import { useState } from "react";
import { useProjects, useRemoveProject, useStopAllProject } from "./queries";
import { SettingsSection } from "./settings-section";

const REASON_LABEL: Record<LiveThreadRef["reason"], string> = {
  running: "Running",
  queued: "Queued",
  merge_conflict: "Merge conflict",
  driver_awake: "Driver awake",
  background_run: "Background run",
};

/** The most recently used project other than `projectId`, or null when none is left (FR-P6). */
export function nextProjectAfterRemove(
  projects: readonly ProjectView[],
  projectId: string,
): string | null {
  let next: ProjectView | null = null;
  for (const project of projects) {
    if (project.id === projectId || project.removedAt !== undefined) continue;
    if (next === null || project.lastUsedAt > next.lastUsedAt) next = project;
  }
  return next?.id ?? null;
}

/**
 * Remove project (FR-P6, FR-P7). The server refuses with 409 `project_busy` while work is live; the
 * dialog then lists the blocking threads and offers Stop all before the user tries again.
 */
export function DangerZone({
  projectId,
  onRemoved,
}: {
  projectId: string;
  onRemoved: (nextProjectId: string | null) => void;
}) {
  const projects = useProjects();
  const name = projects.data?.projects.find((project) => project.id === projectId)?.name;
  const [open, setOpen] = useState(false);
  return (
    <SettingsSection
      title="Danger zone"
      tone="danger"
      description="Remove hides the project here. Its folder, branches and worktrees stay on disk, and adding the same folder again restores it."
    >
      <div>
        <Button
          type="button"
          variant="destructive"
          className="h-11 md:h-9"
          onClick={() => setOpen(true)}
        >
          Remove project
        </Button>
      </div>
      <AlertDialog open={open} onOpenChange={setOpen}>
        {open ? (
          <RemoveDialogBody
            projectId={projectId}
            name={name ?? "this project"}
            onRemoved={() => {
              setOpen(false);
              onRemoved(nextProjectAfterRemove(projects.data?.projects ?? [], projectId));
            }}
          />
        ) : null}
      </AlertDialog>
    </SettingsSection>
  );
}

function RemoveDialogBody({
  projectId,
  name,
  onRemoved,
}: {
  projectId: string;
  name: string;
  onRemoved: () => void;
}) {
  const remove = useRemoveProject(projectId);
  const stopAll = useStopAllProject(projectId);
  const [live, setLive] = useState<readonly LiveThreadRef[]>([]);
  const busy = remove.isPending || stopAll.isPending;
  const removeError =
    remove.isError && busyLiveThreads(remove.error) === null ? remove.error : null;
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Remove {name}?</AlertDialogTitle>
        <AlertDialogDescription>
          Its chats leave the sidebar. Files, branches and worktrees stay on disk.
        </AlertDialogDescription>
      </AlertDialogHeader>
      {live.length > 0 ? (
        <div role="alert" className="flex flex-col gap-2 text-sm">
          <p className="text-pretty">
            {live.length === 1 ? "1 thread is" : `${live.length} threads are`} still working. Stop
            them first.
          </p>
          <ul aria-label="Live threads" className="flex flex-col divide-y rounded-lg border">
            {live.map((thread) => (
              <li key={thread.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 truncate" title={thread.title || undefined}>
                  {thread.title || "Untitled thread"}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {REASON_LABEL[thread.reason]}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {removeError || stopAll.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage(removeError ?? stopAll.error)}
        </p>
      ) : null}
      <AlertDialogFooter>
        <AlertDialogCancel className="h-11 md:h-9" disabled={busy}>
          Cancel
        </AlertDialogCancel>
        {live.length > 0 ? (
          <Button
            type="button"
            variant="destructive"
            className="h-11 md:h-9"
            disabled={busy}
            onClick={() => stopAll.mutate(undefined, { onSuccess: () => setLive([]) })}
          >
            {stopAll.isPending ? <Spinner /> : null}
            Stop all
          </Button>
        ) : (
          <Button
            type="button"
            variant="destructive"
            className="h-11 md:h-9"
            disabled={busy}
            onClick={() =>
              remove.mutate(undefined, {
                onSuccess: onRemoved,
                onError: (error) => setLive(busyLiveThreads(error) ?? []),
              })
            }
          >
            {remove.isPending ? <Spinner /> : null}
            Remove
          </Button>
        )}
      </AlertDialogFooter>
    </AlertDialogContent>
  );
}
