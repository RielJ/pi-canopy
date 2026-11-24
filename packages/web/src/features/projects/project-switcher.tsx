import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { CheckIcon, FolderGit2Icon, PlusIcon } from "lucide-react";
import { repoState } from "./project-switcher-labels";
import { MenuRow, MenuRowText } from "./project-switcher-row";
import { useProjects } from "./queries";

export interface ProjectSwitcherProps {
  /** The project open now: marked current, and without a needs-you dot (FR-P5). */
  activeProjectId: string | undefined;
  onPick: (projectId: string) => void;
  onAddProject: () => void;
}

/**
 * The project switcher (FR-U4): projects by last use, newest first, each with its repo state, a
 * needs-you dot and count for the other projects (FR-P5), and a marker when its path is gone.
 * Add project sits at the bottom.
 */
export function ProjectSwitcher({ activeProjectId, onPick, onAddProject }: ProjectSwitcherProps) {
  const projects = useProjects();
  return (
    <div className="flex flex-col gap-1">
      {projects.isPending ? (
        <div className="flex flex-col gap-0.5" aria-busy>
          <Skeleton className="h-11 w-full rounded-lg" />
          <Skeleton className="h-11 w-full rounded-lg" />
        </div>
      ) : projects.isError ? (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1">
          <p role="alert" className="min-w-0 text-sm text-destructive">
            Could not load projects: {projects.error.message}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void projects.refetch()}
            className="shrink-0 pointer-coarse:h-11"
          >
            Retry
          </Button>
        </div>
      ) : projects.data.length === 0 ? (
        <p className="px-2.5 py-2 text-sm text-muted-foreground">
          No projects yet. Add a git repo to start.
        </p>
      ) : (
        <ul aria-label="Projects" className="flex flex-col gap-0.5">
          {projects.data.map((project) => {
            const current = project.id === activeProjectId;
            const needsYou = current ? 0 : project.needsYou;
            return (
              <li key={project.id}>
                <MenuRow
                  aria-current={current ? "true" : undefined}
                  onClick={() => onPick(project.id)}
                >
                  {current ? <CheckIcon aria-hidden /> : <FolderGit2Icon aria-hidden />}
                  {project.pathMissing ? (
                    // The Missing badge names the state; the subtitle shows which path, cut at
                    // the start so the folder name stays visible.
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{project.name}</span>
                      <span
                        title={project.path}
                        className="truncate font-mono text-xs text-muted-foreground [direction:rtl]"
                      >
                        <bdi dir="ltr">{project.path}</bdi>
                      </span>
                    </span>
                  ) : (
                    <MenuRowText title={project.name} subtitle={repoState(project) || undefined} />
                  )}
                  {project.pathMissing ? <Badge variant="destructive">Missing</Badge> : null}
                  {needsYou > 0 ? (
                    <span className="flex items-center gap-1.5 text-xs font-medium tabular-nums">
                      <span aria-hidden className="size-2 rounded-full bg-status-attention" />
                      {needsYou}
                      <span className="sr-only"> need{needsYou === 1 ? "s" : ""} you</span>
                    </span>
                  ) : null}
                </MenuRow>
              </li>
            );
          })}
        </ul>
      )}
      <Separator />
      <MenuRow onClick={onAddProject}>
        <PlusIcon aria-hidden />
        <MenuRowText title="Add project" />
      </MenuRow>
    </div>
  );
}
