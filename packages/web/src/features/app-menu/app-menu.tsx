import { APP_NAME } from "@/app/app-name";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { AddProjectDialog } from "@/features/projects/add-project-dialog";
import { useProject, useProjectSettings, useStatus } from "@/features/projects/queries";
import { ProjectSwitcher } from "@/features/projects/project-switcher";
import { projectSubtitle } from "@/features/projects/project-switcher-labels";
import { MenuRow, MenuRowText, menuRowClassName } from "@/features/projects/project-switcher-row";
import { useSyncStatus } from "@/features/sync/sync-provider";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  ChevronDownIcon,
  EllipsisIcon,
  FileJsonIcon,
  PlusIcon,
  SettingsIcon,
} from "lucide-react";
import { useState } from "react";
import { StatusCard } from "./status-card";
import { switchTarget } from "./switch-target";

type MenuView = "actions" | "switcher";

/**
 * The ⋯ menu (FR-U1, FR-U2): the app name with its `dev`/`prod` chip, the status card, then the
 * actions. The switcher (FR-U4) replaces the actions in the same popover, so one Escape closes all.
 */
export function AppMenu({ projectId }: { projectId: string | undefined }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<MenuView>("actions");
  const [adding, setAdding] = useState(false);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const inProject = projectId !== undefined;
  const status = useStatus(projectId ?? "", { enabled: open && inProject });
  const settings = useProjectSettings(projectId ?? "", { enabled: open && inProject });
  const sync = useSyncStatus();
  const project = useProject(projectId ?? "");

  function setMenuOpen(next: boolean) {
    setOpen(next);
    if (!next) setView("actions");
  }

  function addProject() {
    setMenuOpen(false);
    setAdding(true);
  }

  function pickProject(id: string) {
    setMenuOpen(false);
    if (id !== projectId) void navigate({ to: switchTarget(pathname), params: { projectId: id } });
  }

  const configFile = `projects/${project?.name ?? projectId ?? ""}.json`;

  return (
    <>
      <Popover open={open} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            aria-label="More"
            className="text-muted-foreground pointer-coarse:size-10"
          >
            <EllipsisIcon />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={8}
          collisionPadding={8}
          aria-label="Menu"
          className="max-h-(--radix-popover-content-available-height) w-[calc(100vw-1rem)] gap-2 overflow-y-auto overscroll-contain rounded-xl p-2 sm:w-90"
        >
          <div className="flex items-center justify-between gap-2 px-2 pt-1">
            <h2 className="truncate text-base font-semibold tracking-tight">{APP_NAME}</h2>
            {status.data === undefined ? null : (
              <Badge variant="secondary" className="font-mono">
                {status.data.env}
              </Badge>
            )}
          </div>
          <StatusCard
            projectName={project?.name ?? projectId}
            onOpenSwitcher={() => setView("switcher")}
            syncStatus={sync.status}
            status={status}
            model={settings.data?.settings.defaultModel}
            modelPending={settings.isPending && inProject}
          />
          <Separator />
          {view === "switcher" ? (
            <div className="flex flex-col gap-1">
              <MenuRow onClick={() => setView("actions")}>
                <ArrowLeftIcon aria-hidden />
                <MenuRowText title="Switch project" />
              </MenuRow>
              <ProjectSwitcher
                activeProjectId={projectId}
                onPick={pickProject}
                onAddProject={addProject}
              />
            </div>
          ) : (
            <nav aria-label="Menu actions" className="flex flex-col gap-0.5">
              <MenuRow onClick={() => setView("switcher")}>
                <ArrowLeftRightIcon aria-hidden />
                <MenuRowText
                  title="Switch project"
                  subtitle={
                    project === undefined ? "Pick another project" : projectSubtitle(project)
                  }
                />
                <ChevronDownIcon aria-hidden className="-rotate-90" />
              </MenuRow>
              {inProject ? (
                <>
                  <Link
                    to="/p/$projectId/settings"
                    params={{ projectId }}
                    className={menuRowClassName}
                    onClick={() => setMenuOpen(false)}
                  >
                    <SettingsIcon aria-hidden />
                    <MenuRowText title="Project settings" subtitle="Name, models, limits" />
                  </Link>
                  <Link
                    to="/p/$projectId/settings"
                    params={{ projectId }}
                    search={{ section: "config" }}
                    className={menuRowClassName}
                    onClick={() => setMenuOpen(false)}
                  >
                    <FileJsonIcon aria-hidden />
                    <MenuRowText title="Project config" subtitle={configFile} />
                  </Link>
                </>
              ) : null}
              <MenuRow onClick={addProject}>
                <PlusIcon aria-hidden />
                <MenuRowText title="Add project" subtitle="Register a git repo" />
              </MenuRow>
              {inProject ? (
                <Link
                  to="/p/$projectId/chats"
                  params={{ projectId }}
                  search={{ archived: true }}
                  className={menuRowClassName}
                  onClick={() => setMenuOpen(false)}
                >
                  <ArchiveIcon aria-hidden />
                  <MenuRowText title="Archived chats" subtitle="Chats you put away" />
                </Link>
              ) : null}
            </nav>
          )}
        </PopoverContent>
      </Popover>
      <AddProjectDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={(id) => void navigate({ to: "/p/$projectId", params: { projectId: id } })}
      />
    </>
  );
}
