import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { useNavigate } from "@tanstack/react-router";
import { NetworkIcon } from "lucide-react";

/** The Taken or Waiting chip, when one applies (FR-R7). */
export function taskStateChip(row: Pick<TaskRow, "state">): string | null {
  if (row.state === "taken") return "Taken";
  if (row.state === "waiting") return "Waiting";
  return null;
}

/** The row's accessible name: the title, then the kind, the chip and the meta line. */
function rowLabel(row: TaskRow): string {
  const chip = taskStateChip(row);
  return [
    row.title,
    KIND_LABELS[row.kind],
    ...(chip === null ? [] : [chip]),
    row.slug,
    ...row.tags.map((tag) => `#${tag}`),
    ...(row.unblocks > 0 ? [`unblocks ${row.unblocks}`] : []),
  ].join(", ");
}

/**
 * One Tracker row (FR-R7): kind icon, title, a meta line with the slug, tags and the Taken or
 * Waiting chip, "unblocks N", and Show in graph for a taken task. The whole row opens the sheet.
 */
export function TrackerTaskRow({
  projectId,
  row,
  onOpen,
}: {
  projectId: string;
  row: TaskRow;
  onOpen(): void;
}) {
  const navigate = useNavigate();
  const Icon = KIND_ICONS[row.kind];
  const chip = taskStateChip(row);
  const closed = row.closed !== null;
  return (
    <li
      data-task-id={row.id}
      className="relative flex min-h-14 items-center gap-1 rounded-lg hover:bg-muted/50"
    >
      <button
        type="button"
        aria-label={rowLabel(row)}
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-lg px-3 py-2.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span
            dir="auto"
            className={
              closed
                ? "text-sm text-muted-foreground line-through text-pretty wrap-anywhere"
                : "text-sm font-medium text-pretty wrap-anywhere"
            }
          >
            {row.title}
          </span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <code className="min-w-0 truncate font-mono">{row.slug}</code>
            {row.tags.map((tag) => (
              <span key={tag} className="truncate">
                #{tag}
              </span>
            ))}
            {chip === null ? null : <Badge variant="secondary">{chip}</Badge>}
            {row.unblocks > 0 ? (
              <span className="whitespace-nowrap tabular-nums">unblocks {row.unblocks}</span>
            ) : null}
          </span>
        </span>
      </button>
      {row.takenBy === null || closed ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              aria-label={`Show ${row.title} in graph`}
              className="mr-1 size-11 shrink-0 text-muted-foreground"
              onClick={() =>
                void navigate({
                  to: "/p/$projectId",
                  params: { projectId },
                  search: { focus: row.takenBy ?? undefined },
                })
              }
            >
              <NetworkIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Show in graph</TooltipContent>
        </Tooltip>
      )}
    </li>
  );
}
