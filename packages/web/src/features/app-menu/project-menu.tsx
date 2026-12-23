import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AddProjectDialog } from "@/features/projects/add-project-dialog";
import { ProjectSwitcher } from "@/features/projects/project-switcher";
import { useProject } from "@/features/projects/queries";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { switchTarget } from "./switch-target";

/** The open project's name in the header. It opens the project switcher (SE-4). */
export function ProjectMenu({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const name = useProject(projectId)?.name ?? projectId;

  function pick(id: string) {
    setOpen(false);
    if (id !== projectId) void navigate({ to: switchTarget(pathname), params: { projectId: id } });
  }

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            aria-label={`Project ${name}`}
            title={name}
            className="-ml-2 min-w-0 shrink gap-2 px-2 pointer-coarse:h-11"
          >
            <span className="page-title truncate">{name}</span>
            <ChevronDownIcon aria-hidden className="text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={8}
          collisionPadding={8}
          aria-label="Switch project"
          className="max-h-(--radix-popover-content-available-height) w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-xl p-2 sm:w-80"
        >
          <ProjectSwitcher
            activeProjectId={projectId}
            onPick={pick}
            onAddProject={() => {
              setOpen(false);
              setAdding(true);
            }}
          />
        </PopoverContent>
      </Popover>
      <AddProjectDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={(id) => void navigate({ to: "/p/$projectId/setup", params: { projectId: id } })}
      />
    </>
  );
}
