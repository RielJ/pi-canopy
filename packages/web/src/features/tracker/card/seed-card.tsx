import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { cn } from "@/lib/utils";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { TaskPriority, TaskRow } from "@pi-canopy/shared/tasks/task";
import { Link, useNavigate } from "@tanstack/react-router";
import { NetworkIcon } from "lucide-react";
import { PRIORITY_LABELS } from "../tracker-list";
import { priorityChipClassName, priorityLabel } from "./priority-icon";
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
  threadsById: ReadonlyMap<string, ChatRow> | undefined;
  allTags: readonly string[];
  now: number;
  selected: boolean;
  /** Any card is selected: every checkbox shows (SP-13). */
  selecting: boolean;
  onSelect(selected: boolean): void;
  onOpen(): void;
  onOpenTask(taskId: string): void;
  onTag(tag: string): void;
  onPriority(priority: TaskPriority): void;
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

/** The pressable pills on a card: priority chip and tags. */
const PILL_FOCUS =
  "outline-none focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:py-0.5";

/**
 * One seed card (SP-13 … SP-20): one leading slot, then the title with its priority chip and tag
 * pills, then the meta line under the title. A full-size button behind the content opens the
 * sheet; pills, links, the checkbox and the ⋯ menu sit above it, so a click on them never opens
 * the sheet.
 *
 * The leading slot shows the kind icon and swaps to the checkbox on hover, on focus anywhere in the
 * card, and on every card once any seed is selected; both share one box, so nothing shifts. On a
 * coarse pointer the slot always holds the checkbox (44 px hit area from a negative inset, not
 * layout width) and the kind icon moves inline before the title. The ⋯ menu and Show in graph
 * overlay the right edge on a fine pointer and reserve no width; on touch they stay in flow.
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
  const priority = row.priority;
  return (
    <li
      data-task-id={row.id}
      data-selected={selected || undefined}
      className="group/card relative flex items-start gap-2.5 px-3 py-1.5 hover:bg-muted/50 data-selected:bg-muted/60 has-[[data-card-open]:focus-visible]:ring-3 has-[[data-card-open]:focus-visible]:ring-ring/50 has-[[data-card-open]:focus-visible]:ring-inset"
    >
      <button
        type="button"
        data-card-open
        aria-label={seedCardLabel(row, now)}
        onClick={props.onOpen}
        className="absolute inset-0 outline-none"
      />
      {/* The leading slot: one 18 px box, the height of the title line. */}
      <div className="relative flex h-[1.125rem] w-4 shrink-0 items-center justify-center">
        <Icon
          aria-hidden
          className={cn(
            "size-4 text-muted-foreground pointer-coarse:hidden",
            revealed ? "opacity-0" : "group-focus-within/card:opacity-0 group-hover/card:opacity-0",
          )}
        />
        <label
          className={cn(
            "pointer-events-auto absolute inset-0 z-10 flex cursor-pointer items-center justify-center pointer-coarse:-inset-3.5",
            revealed
              ? "opacity-100"
              : "opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100 pointer-coarse:opacity-100",
          )}
        >
          <Checkbox
            checked={selected}
            aria-label={`Select ${row.title}`}
            onCheckedChange={(checked) => props.onSelect(checked === true)}
          />
        </label>
      </div>
      <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 leading-[1.125rem]">
          <Icon
            aria-hidden
            className="hidden size-4 shrink-0 text-muted-foreground pointer-coarse:block"
          />
          <span
            dir="auto"
            className={cn(
              "mr-0.5 text-sm leading-[1.125rem] text-pretty wrap-anywhere",
              closed ? "text-muted-foreground line-through" : "font-medium",
            )}
          >
            {row.title}
          </span>
          {priority === undefined ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={priorityLabel(priority)}
                  onClick={() => props.onPriority(priority)}
                  className={cn(LIFT, priorityChipClassName(priority), PILL_FOCUS)}
                >
                  {PRIORITY_LABELS[priority]}
                </button>
              </TooltipTrigger>
              <TooltipContent>{priorityLabel(priority)}</TooltipContent>
            </Tooltip>
          )}
          {row.tags.map((tag) => (
            <button
              key={tag}
              type="button"
              aria-label={`Filter by #${tag}`}
              onClick={() => props.onTag(tag)}
              className={cn(
                LIFT,
                tagColor(tag),
                "max-w-48 truncate rounded-full px-2 py-px text-xs leading-4 font-medium",
                PILL_FOCUS,
              )}
            >
              #{tag}
            </button>
          ))}
        </div>
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs leading-4 text-muted-foreground">
          <span className="wrap-anywhere">
            {date.verb}{" "}
            <Tooltip>
              <TooltipTrigger asChild>
                <time
                  dateTime={new Date(date.at).toISOString()}
                  // The tooltip trigger: it must take focus, so the full date reaches keyboard users.
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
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
      <div
        className={cn(
          "pointer-events-auto relative z-10 flex shrink-0 items-center",
          // Touch: in flow at 44 px, pulled into the row's padding so the row stays short.
          "pointer-coarse:-my-3",
          // Fine pointer: overlays the right edge, reserves no width, shown on hover, focus or open.
          "pointer-fine:absolute pointer-fine:top-1 pointer-fine:right-2 pointer-fine:gap-0.5 pointer-fine:rounded-md pointer-fine:border pointer-fine:bg-background pointer-fine:p-0.5 pointer-fine:shadow-xs",
          "pointer-fine:opacity-0 pointer-fine:group-focus-within/card:opacity-100 pointer-fine:group-hover/card:opacity-100 pointer-fine:has-data-[state=open]:opacity-100",
        )}
      >
        {row.takenBy === null || closed ? null : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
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
