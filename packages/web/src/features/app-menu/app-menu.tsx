import { APP_NAME } from "@/app/app-name";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { PairDeviceDialog } from "@/features/pair-device/pair-device-dialog";
import { usePairDevice } from "@/features/pair-device/use-pair-device";
import { AddProjectDialog } from "@/features/projects/add-project-dialog";
import { useProject, useStatus } from "@/features/projects/queries";
import { ProjectSwitcher } from "@/features/projects/project-switcher";
import { projectSubtitle } from "@/features/projects/project-switcher-labels";
import { MenuRow, MenuRowText, menuRowClassName } from "@/features/projects/project-switcher-row";
import { useSyncStatus } from "@/features/sync/sync-provider";
import { errorMessage } from "@/lib/api/errors";
import { useRequestId } from "@/lib/use-request-id";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  ChevronDownIcon,
  EllipsisIcon,
  SettingsIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { StatusCard } from "./status-card";
import { switchTarget } from "./switch-target";
import { useReloadOnSwap, useStartUpdate, useUpdateStatus } from "./update-queries";
import { UpdateRow } from "./update-row";

function reloadPage() {
  window.location.reload();
}

type MenuView = "actions" | "switcher";

/**
 * The ⋯ menu (FR-U1, FR-U2): the app name with its `dev`/`prod` chip, the status card, then the
 * actions. The switcher (FR-U4) replaces the actions in the same popover, so one Escape closes all.
 */
export function AppMenu({
  projectId,
  reload = reloadPage,
}: {
  projectId: string | undefined;
  /** Default `window.location.reload()`; tests pass a spy. */
  reload?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<MenuView>("actions");
  const [adding, setAdding] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pairDevice = usePairDevice();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const inProject = projectId !== undefined;
  const status = useStatus(projectId ?? "", { enabled: open && inProject });
  const sync = useSyncStatus();
  const project = useProject(projectId ?? "");
  const update = useUpdateStatus({ open });
  const startUpdate = useStartUpdate();
  const requestId = useRequestId();
  useReloadOnSwap(update.data, reload);

  function setMenuOpen(next: boolean) {
    setOpen(next);
    if (!next) setView("actions");
  }

  function addProject() {
    setMenuOpen(false);
    setAdding(true);
  }

  function openPairDevice() {
    setMenuOpen(false);
    pairDevice.openFrom(trigger.current);
  }

  function pickProject(id: string) {
    setMenuOpen(false);
    if (id !== projectId) void navigate({ to: switchTarget(pathname), params: { projectId: id } });
  }

  return (
    <>
      <Popover open={open} onOpenChange={setMenuOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size="icon-lg"
            aria-label="More"
            className="shrink-0 text-muted-foreground pointer-coarse:size-11"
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
          />
          <UpdateRow
            status={update.data}
            now={update.dataUpdatedAt}
            starting={startUpdate.isPending}
            startError={startUpdate.isError ? errorMessage(startUpdate.error) : undefined}
            onUpdate={() => startUpdate.mutate(requestId("update"))}
            onReload={reload}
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
                <Link
                  to="/p/$projectId/settings"
                  params={{ projectId }}
                  className={menuRowClassName}
                  onClick={() => setMenuOpen(false)}
                >
                  <SettingsIcon aria-hidden />
                  <MenuRowText title="Project settings" subtitle="Name, models, limits" />
                </Link>
              ) : null}
              <MenuRow onClick={openPairDevice}>
                <SmartphoneIcon aria-hidden />
                <MenuRowText title="Pair a device" subtitle="Show a QR code for your phone" />
              </MenuRow>
              {inProject ? (
                <Link
                  to="/p/$projectId/terminal/all"
                  params={{ projectId }}
                  search={{ archived: true }}
                  className={menuRowClassName}
                  onClick={() => setMenuOpen(false)}
                >
                  <ArchiveIcon aria-hidden />
                  <MenuRowText
                    title="Archived sessions"
                    subtitle="Sessions you closed or put away"
                  />
                </Link>
              ) : null}
            </nav>
          )}
        </PopoverContent>
      </Popover>
      <AddProjectDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={(id) => void navigate({ to: "/p/$projectId/setup", params: { projectId: id } })}
      />
      <PairDeviceDialog pair={pairDevice} />
    </>
  );
}
