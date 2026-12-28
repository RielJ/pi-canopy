import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTasks, useTaskWrites } from "@/features/tasks/queries";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { TaskPicker } from "@/features/tracker/compose/task-picker";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import { Link } from "@tanstack/react-router";
import { LinkIcon, SproutIcon, UnlinkIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { Fold } from "./fold";
import { linkedSeeds, type LinkedSeed, type SeedLink } from "./overview-model";
import { ROW_BUTTON } from "./skills-section";

const LINK_LABEL = {
  working: "Working on",
  worked: "Worked on",
  filed: "Filed",
} as const satisfies Record<SeedLink, string>;

function TaskLinkRow({
  projectId,
  seed: { task, link },
  isBusy,
  onUnlink,
}: {
  projectId: string;
  seed: LinkedSeed;
  isBusy: boolean;
  onUnlink: () => void;
}) {
  const Icon = KIND_ICONS[task.kind];
  return (
    <li className="flex min-w-0 items-center gap-1">
      <Link
        to="/p/$projectId/tracker"
        params={{ projectId }}
        search={{ task: task.id }}
        className={cn(ROW_BUTTON, "w-auto flex-1")}
      >
        <Icon
          aria-label={KIND_LABELS[task.kind]}
          className="size-3.5 shrink-0 text-muted-foreground/70"
        />
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            task.closed !== null && "text-muted-foreground line-through",
          )}
        >
          {task.title}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{LINK_LABEL[link]}</span>
      </Link>
      {link === "working" ? (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="shrink-0 text-muted-foreground pointer-coarse:size-11"
          aria-label={`Unlink ${task.title}`}
          title="Unlink"
          disabled={isBusy}
          onClick={onUnlink}
        >
          <UnlinkIcon />
        </Button>
      ) : null}
    </li>
  );
}

/**
 * The tasks this thread works on, worked on or filed. A thread holds one open task at a time, so
 * Link a task shows only while it holds none.
 */
export function TasksSection({ projectId, threadId }: { projectId: string; threadId: string }) {
  const tasks = useTasks(projectId);
  const { link, unlink } = useTaskWrites(projectId);
  const [isPicking, setIsPicking] = useState(false);
  const seeds = useMemo(() => linkedSeeds(tasks.data ?? [], threadId), [tasks.data, threadId]);
  const isBusy = link.isPending || unlink.isPending;

  function openPicker(isOpen: boolean) {
    link.reset();
    setIsPicking(isOpen);
  }

  return (
    <Fold
      fold="seeds"
      threadId={threadId}
      icon={SproutIcon}
      title="Tasks"
      summary={seeds.length === 0 ? "none" : `${seeds.length} linked`}
    >
      {seeds.length === 0 ? null : (
        <ul className="flex flex-col">
          {seeds.map((seed) => (
            <TaskLinkRow
              key={seed.task.id}
              projectId={projectId}
              seed={seed}
              isBusy={isBusy}
              onUnlink={() => unlink.mutate(seed.task.id)}
            />
          ))}
        </ul>
      )}
      {unlink.isError ? (
        <p role="alert" className="py-1 text-xs text-destructive">
          {errorMessage(unlink.error)}
        </p>
      ) : null}
      {seeds.some((seed) => seed.link === "working") ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-1 pointer-coarse:h-11"
          disabled={tasks.data === undefined || isBusy}
          onClick={() => openPicker(true)}
        >
          <LinkIcon data-icon="inline-start" />
          Link a task
        </Button>
      )}
      <Dialog open={isPicking} onOpenChange={openPicker}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Link a task</DialogTitle>
            <DialogDescription>
              It is marked done when this work is merged into the base branch.
            </DialogDescription>
          </DialogHeader>
          <TaskPicker
            projectId={projectId}
            onPick={(task) => {
              if (link.isPending) return;
              link.mutate({ taskId: task.id, threadId }, { onSuccess: () => openPicker(false) });
            }}
          />
          {link.isError ? (
            <p role="alert" className="text-xs text-destructive">
              {errorMessage(link.error)}
            </p>
          ) : null}
        </DialogContent>
      </Dialog>
    </Fold>
  );
}
