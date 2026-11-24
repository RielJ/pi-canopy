import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { CheckIcon, FolderGit2Icon, PlusIcon } from "lucide-react";
import { projectSubtitle } from "./project-switcher-labels";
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
        <div className="flex flex-col gap-2 p-2" aria-busy>
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : projects.isError ? (
        <p role="alert" className="p-2 text-sm text-destructive">
          Could not load projects: {projects.error.message}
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
                  <MenuRowText title={project.name} subtitle={projectSubtitle(project)} />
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
