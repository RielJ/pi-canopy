import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { cn } from "@/lib/utils";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { Link, useNavigate } from "@tanstack/react-router";
import { NetworkIcon } from "lucide-react";
import { PriorityGlyph, priorityLabel } from "./priority-icon";
import { fullDate, relativeDate } from "./relative-date";
import { SeedRowMenu } from "./seed-row-menu";
import { tagColor } from "./tag-color";

/** The Taken / Waiting / Done / Dropped word in the accessible name. Ready says nothing. */
const STATE_WORD = {
  ready: null,
  taken: "Taken",
  waiting: "Waiting",
  done: "Done",
  dropped: "Dropped",
} as const satisfies Record<TaskRow["state"], string | null>;

/** "opened 3d ago" on an open seed; "done 2d ago" or "dropped 2d ago" on a closed one (SP-16). */
function dateLine(row: TaskRow): { verb: string; at: number } {
  return row.closed === null
    ? { verb: "opened", at: row.createdAt }
    : { verb: row.closed, at: row.updatedAt };
}

/** One accessible name: title, kind, state, priority, tags, date, unblocks (spec §8). */
export function seedCardLabel(row: TaskRow, now: number): string {
  const state = STATE_WORD[row.state];
  const date = dateLine(row);
  return [
    row.title,
    KIND_LABELS[row.kind],
    ...(state === null ? [] : [state]),
    priorityLabel(row.priority),
    ...row.tags.map((tag) => `#${tag}`),
    `${date.verb} ${relativeDate(date.at, now)}`,
    ...(row.unblocks > 0 ? [`unblocks ${row.unblocks}`] : []),
  ].join(", ");
}

/** Interactive bits sit above the card's full-size open button. */
const LIFT = "pointer-events-auto relative z-10";
const LINK =
  "font-medium text-foreground/80 underline-offset-2 outline-none hover:underline focus-visible:underline";

export interface SeedCardProps {
  projectId: string;
  row: TaskRow;
  /** Rows by id, for "Waiting on <seed>". */
  rowsById: ReadonlyMap<string, TaskRow>;
  threadsById: ReadonlyMap<string, ChatListItem> | undefined;
  allTags: readonly string[];
  now: number;
  selected: boolean;
  /** Any card is selected: every checkbox shows (SP-13). */
  selecting: boolean;
  onSelect(selected: boolean): void;
  onOpen(): void;
  onOpenTask(taskId: string): void;
  onTag(tag: string): void;
}

function ThreadName({
  projectId,
  id,
  threadsById,
  fallback,
}: {
  projectId: string;
  id: string;
  threadsById: SeedCardProps["threadsById"];
  fallback: string;
}) {
  const thread = threadsById?.get(id);
  if (thread === undefined) return <>{fallback}</>;
  return (
    <Link
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ projectId, rootId: thread.rootId, threadId: thread.id }}
      dir="auto"
      className={cn(LIFT, LINK, "wrap-anywhere")}
    >
      {thread.title}
    </Link>
  );
}

/**
 * One seed card (SP-13 … SP-20): checkbox, priority, kind icon, title and tag pills, then the meta
 * line. A full-size button behind the content opens the sheet; pills, links, the checkbox and the
 * ⋯ menu sit above it, so a click on them never opens the sheet.
 */
export function SeedCard(props: SeedCardProps) {
  const { projectId, row, rowsById, threadsById, now, selected, selecting } = props;
  const navigate = useNavigate();
  const Icon = KIND_ICONS[row.kind];
  const closed = row.closed !== null;
  const date = dateLine(row);
  const blocker =
    row.state === "waiting"
      ? row.blockedBy
          .map((id) => rowsById.get(id))
          .find((r) => r !== undefined && r.closed === null)
      : undefined;
  const revealed = selecting || selected;
  return (
    <li
      data-task-id={row.id}
      data-selected={selected || undefined}
      className="group/card relative flex items-start gap-1 rounded-lg px-1 py-1.5 hover:bg-muted/50 data-selected:bg-muted/60 has-[[data-card-open]:focus-visible]:ring-3 has-[[data-card-open]:focus-visible]:ring-ring/50"
    >
      <button
        type="button"
        data-card-open
        aria-label={seedCardLabel(row, now)}
        onClick={props.onOpen}
        className="absolute inset-0 rounded-lg outline-none"
      />
      <label
        className={cn(
          LIFT,
          "flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md pointer-coarse:size-11",
          // Shown on hover, on focus, always on touch, and on every card once any is selected.
          revealed
            ? "opacity-100"
            : "opacity-0 group-hover/card:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100",
        )}
      >
        <Checkbox
          checked={selected}
          aria-label={`Select ${row.title}`}
          onCheckedChange={(checked) => props.onSelect(checked === true)}
        />
      </label>
      <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-1 py-1.5 pr-1">
        <div className="flex min-w-0 items-start gap-2">
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                role="img"
                aria-label={priorityLabel(row.priority)}
                className={cn(LIFT, "mt-0.5 flex")}
              >
                <PriorityGlyph priority={row.priority} />
              </span>
            </TooltipTrigger>
            <TooltipContent>{priorityLabel(row.priority)}</TooltipContent>
          </Tooltip>
          <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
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
            {row.tags.map((tag) => (
              <button
                key={tag}
                type="button"
                aria-label={`Filter by #${tag}`}
                onClick={() => props.onTag(tag)}
                className={cn(
                  LIFT,
                  tagColor(tag),
                  "max-w-48 truncate rounded-full px-2 py-0.5 text-xs font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:py-1",
                )}
              >
                #{tag}
              </button>
            ))}
          </div>
        </div>
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-12 text-xs text-muted-foreground">
          <span className="wrap-anywhere">
            {date.verb}{" "}
            <Tooltip>
              <TooltipTrigger asChild>
                <time
                  dateTime={new Date(date.at).toISOString()}
                  tabIndex={0}
                  className={cn(LIFT, "rounded-sm outline-none focus-visible:underline")}
                >
                  {relativeDate(date.at, now)}
                </time>
              </TooltipTrigger>
              <TooltipContent>{fullDate(date.at)}</TooltipContent>
            </Tooltip>
            {closed ? null : (
              <>
                {" by "}
                {row.filedBy.kind === "user" ? (
                  "you"
                ) : (
                  <ThreadName
                    projectId={projectId}
                    id={row.filedBy.threadId}
                    threadsById={threadsById}
                    fallback="an agent"
                  />
                )}
              </>
            )}
          </span>
          {row.state === "taken" && row.takenBy !== null ? (
            <span className="wrap-anywhere">
              Taken by{" "}
              <ThreadName
                projectId={projectId}
                id={row.takenBy}
                threadsById={threadsById}
                fallback="a thread"
              />
            </span>
          ) : null}
          {blocker === undefined ? null : (
            <span className="min-w-0 wrap-anywhere">
              Waiting on{" "}
              <button
                type="button"
                dir="auto"
                onClick={() => props.onOpenTask(blocker.id)}
                className={cn(LIFT, LINK, "text-left wrap-anywhere")}
              >
                {blocker.title}
              </button>
            </span>
          )}
          {row.unblocks > 0 ? (
            <span className="whitespace-nowrap tabular-nums">Unblocks {row.unblocks}</span>
          ) : null}
        </p>
      </div>
      <div className={cn(LIFT, "flex shrink-0 items-center")}>
        {row.takenBy === null || closed ? null : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Show ${row.title} in graph`}
                className="text-muted-foreground pointer-coarse:size-11"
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
        <SeedRowMenu projectId={projectId} row={row} allTags={props.allTags} />
      </div>
    </li>
  );
}
