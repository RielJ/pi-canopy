import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useChatRows } from "@/features/chat-list/queries";
import { useProjectShells } from "@/features/shells/queries";
import { shellName } from "@/features/shells/shell-name";
import { useNewShell } from "@/features/shells/use-new-shell";
import { useSyncClient } from "@/features/sync/sync-provider";
import { KIND_ICONS } from "@/features/tasks/task-kind";
import { type ThreadTasks, useThreadTasks } from "@/features/tasks/thread-tasks";
import { nodeTag, numberHint } from "@/features/threads/node-tag";
import { useRoots } from "@/features/threads/queries";
import { startedBy } from "@/features/threads/started-by";
import { SleepGlyph, StatusGlyph, TONE_TEXT } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { Link } from "@tanstack/react-router";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  HistoryIcon,
  MessageSquareTextIcon,
  PlusIcon,
  SquareTerminalIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useDoneSessions } from "./done-sessions";
import {
  isInOpenSession,
  sessionGroups,
  type FoldChoices,
  type Guide,
  type SessionRow,
  type ShellRow,
} from "./session-rows";
import { useWarmRows } from "./use-warm-rows";

const ROW = "relative flex h-8 items-center rounded-md pr-2.5 pl-2 max-lg:h-12 max-lg:pr-3";
const CURRENT_ROW =
  "bg-primary/14 before:absolute before:left-0 before:h-4 before:w-[3px] before:rounded-full before:bg-primary";
/** The link covers the row, so a click beside the title opens it too. */
const ROW_LINK =
  "min-w-0 flex-1 truncate pl-1 leading-5 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-3 focus-visible:after:ring-ring/50";
const FILTER_ITEM = "text-muted-foreground data-[state=on]:text-foreground pointer-coarse:h-11";
const HEADER_BUTTON = "text-muted-foreground pointer-coarse:size-11";

/**
 * The project's open sessions, each with its agents, shells and the sessions it started below it
 * (SE-3, SH-1). The left column of Terminals, or its whole page on a phone. Sessions that are merged
 * and quiet are behind Done, each on its own merits: a done one leaves the active session that
 * started it. History opens All sessions, + starts something.
 */
export function SessionList({
  projectId,
  currentId,
  shownIds,
  isNew = false,
}: {
  projectId: string;
  /** The session, agent or shell on screen. */
  currentId: string | undefined;
  /** The threads and shells in every pane, with several side by side. */
  shownIds: ReadonlySet<string>;
  /** A new session is on screen: it gets the first row before it exists. */
  isNew?: boolean;
}) {
  const chats = useChatRows({ archived: false });
  const { data: shells } = useProjectShells(projectId);
  const [folds, setFolds] = useState<FoldChoices>(new Map());
  const done = useDoneSessions(chats.data, shells);
  const roots = useRoots();
  const started = useMemo(() => startedBy(roots.data), [roots.data]);
  const [wantsDone, setWantsDone] = useState(false);
  const doneCount = (chats.data ?? []).filter(
    (thread) =>
      thread.id === thread.rootId && isInOpenSession(thread) && done?.has(thread.id) === true,
  ).length;
  const showsDone = wantsDone && doneCount > 0;
  const groups = useMemo(
    () =>
      // Until both are here, a done session would show for a moment and go.
      done === undefined
        ? []
        : sessionGroups(chats.data ?? [], {
            currentId,
            folds,
            shells,
            started,
            isListed: (id) => done.has(id) === showsDone,
          }),
    [chats.data, currentId, done, folds, shells, showsDone, started],
  );
  const tasks = useThreadTasks(projectId);
  const client = useSyncClient();
  useWarmRows(groups);

  return (
    <nav aria-label="Sessions" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-1 border-b pr-3 pl-4.5 max-lg:h-12 max-lg:pr-2">
        <h2 className={cn("flex-1 text-sm text-muted-foreground", doneCount > 0 && "sr-only")}>
          Sessions
        </h2>
        {doneCount > 0 ? (
          <ToggleGroup
            type="single"
            size="sm"
            spacing={1}
            aria-label="Show sessions"
            value={showsDone ? "done" : "active"}
            // Empty when the picked one is pressed again: one of them always stays on.
            onValueChange={(value) => {
              if (value !== "") setWantsDone(value === "done");
            }}
            className="-ml-2.5 mr-auto"
          >
            <ToggleGroupItem value="active" className={FILTER_ITEM}>
              Active
            </ToggleGroupItem>
            <ToggleGroupItem value="done" className={FILTER_ITEM}>
              Done
              <span className="tabular-nums">{doneCount}</span>
            </ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        <Button asChild variant="ghost" size="icon" className={HEADER_BUTTON}>
          <Link to="/p/$projectId/terminal/all" params={{ projectId }} aria-label="All sessions">
            <HistoryIcon aria-hidden />
          </Link>
        </Button>
        <AddMenu projectId={projectId} />
      </div>
      {/* Below lg the page scrolls. A scroll container that contains its overscroll would keep the
          swipe from it, even with nothing of its own to scroll. */}
      <div className="min-h-0 flex-1 p-2 lg:overflow-y-auto lg:overscroll-contain">
        {chats.isError ? (
          <div role="alert" className="flex flex-col items-start gap-2 p-2.5 text-sm">
            <p className="text-destructive">Couldn't load sessions: {chats.error.message}</p>
            <Button size="sm" variant="outline" onClick={() => void chats.refetch()}>
              Try again
            </Button>
          </div>
        ) : chats.data !== undefined && done !== undefined && groups.length === 0 && !isNew ? (
          <p className="p-2.5 text-sm text-muted-foreground">
            {doneCount > 0 ? "No active sessions." : "No open sessions."}
          </p>
        ) : (
          <ul className="flex flex-col gap-2 max-lg:gap-1">
            {isNew && !showsDone ? (
              <li className={cn(ROW, CURRENT_ROW)}>
                <span className="ml-5 flex w-5 shrink-0 justify-center text-status-neutral">
                  <StatusGlyph tone="neutral" />
                </span>
                <span aria-current="page" className="pl-1 text-[13px] leading-5 font-semibold">
                  New session
                </span>
              </li>
            ) : null}
            {groups.map((group) => (
              <li key={group.id}>
                <ul>
                  {group.rows.map((row) =>
                    row.kind === "shell" ? (
                      <ShellRowView
                        key={row.shell.id}
                        projectId={projectId}
                        row={row}
                        indent={group.indent}
                        isCurrent={row.shell.id === currentId}
                        isShown={shownIds.has(row.shell.id)}
                      />
                    ) : (
                      <SessionRowView
                        key={row.thread.id}
                        projectId={projectId}
                        row={row}
                        indent={group.indent}
                        isCurrent={row.thread.id === currentId}
                        isShown={shownIds.has(row.thread.id)}
                        tasks={tasks.get(row.thread.id)}
                        // The finger is down: load it while the tap finishes.
                        onPress={() => void client.warm(row.thread.id)}
                        onFold={(isOpen) =>
                          setFolds((current) => new Map(current).set(row.thread.id, isOpen))
                        }
                      />
                    ),
                  )}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </nav>
  );
}

function AddMenu({ projectId }: { projectId: string }) {
  const newShell = useNewShell(projectId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className={HEADER_BUTTON} aria-label="New">
          <PlusIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem asChild>
          <Link to="/p/$projectId/terminal/new" params={{ projectId }}>
            <MessageSquareTextIcon />
            New session
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => newShell()}>
          <SquareTerminalIcon />
          New shell
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/p/$projectId/terminal/all" params={{ projectId }}>
            <HistoryIcon />
            Resume an old pi session
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ShellRowView({
  projectId,
  row,
  indent,
  isCurrent,
  isShown,
}: {
  projectId: string;
  row: ShellRow;
  indent: number;
  isCurrent: boolean;
  isShown: boolean;
}) {
  const { shell, depth } = row;
  const name = shellName(shell);
  const isRunning = shell.state.kind === "running";
  return (
    <li className={cn(ROW, isCurrent ? CURRENT_ROW : isShown ? "bg-muted" : "hover:bg-muted/60")}>
      <Guides guides={row.guides} indent={indent} />
      {depth === 0 ? (
        <span aria-hidden className="w-5 shrink-0" />
      ) : (
        <Connector isLast={row.isLast} isShort={false} indent={indent} />
      )}
      <span
        className={cn(
          "flex w-5 shrink-0 justify-center",
          isRunning ? "text-status-running" : "text-muted-foreground",
        )}
      >
        <SquareTerminalIcon aria-hidden className="size-3.5" />
      </span>
      <Link
        to="/p/$projectId/terminal/shell/$shellId"
        params={{ projectId, shellId: shell.id }}
        aria-current={isCurrent ? "page" : undefined}
        title={name}
        className={cn(ROW_LINK, "font-mono text-xs max-lg:text-sm")}
      >
        {name}
        <span className="sr-only">
          , shell{isRunning ? ", running" : shell.state.kind === "asleep" ? ", asleep" : ""}
        </span>
      </Link>
    </li>
  );
}

function Guides({ guides, indent }: { guides: readonly Guide[]; indent: number }) {
  return guides.map((guide, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- a guide is its level
    <GuideLine key={index} guide={guide} indent={indent} />
  ));
}

export function SessionRowView({
  projectId,
  row,
  indent,
  isCurrent,
  isShown,
  tasks,
  time,
  onPress,
  onFold,
}: {
  projectId: string;
  row: SessionRow;
  indent: number;
  isCurrent: boolean;
  /** In a pane, but not the focused one. */
  isShown: boolean;
  /** The tasks it works on or finished. */
  tasks?: ThreadTasks | undefined;
  /** Shown on a row with no note. */
  time?: string;
  /** The pointer went down on the row's link. */
  onPress?: () => void;
  onFold: (isOpen: boolean) => void;
}) {
  const { thread, isSession, isOpen, note, tone } = row;
  const isTop = row.depth === 0;
  const isAsleep = thread.sleep === "asleep" && tone === "neutral";
  const spokenStatus =
    isAsleep && thread.status.kind === "idle" ? "Asleep" : formatThreadStatus(thread.status);
  return (
    <li className={cn(ROW, isCurrent ? CURRENT_ROW : isShown ? "bg-muted" : "hover:bg-muted/60")}>
      <Guides guides={row.guides} indent={indent} />
      {isTop ? null : (
        <Connector isLast={row.isLast} isShort={isOpen !== undefined} indent={indent} />
      )}
      {isOpen === undefined ? (
        isTop ? (
          <span aria-hidden className="w-5 shrink-0" />
        ) : null
      ) : (
        <button
          type="button"
          aria-expanded={isOpen}
          aria-label={`${row.holds} of ${thread.title}`}
          onClick={() => onFold(!isOpen)}
          // Above the row's link; on touch the target grows past its 20 px without moving anything.
          className="relative z-10 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3.5"
        >
          {isOpen ? (
            <ChevronDownIcon aria-hidden className="size-3.5" />
          ) : (
            <ChevronRightIcon aria-hidden className="size-3.5" />
          )}
        </button>
      )}
      <span className={cn("flex w-5 shrink-0 justify-center", TONE_TEXT[tone])}>
        {isAsleep ? <SleepGlyph /> : <StatusGlyph tone={tone} />}
      </span>
      <Link
        to="/p/$projectId/r/$rootId/t/$threadId"
        params={{ projectId, rootId: thread.rootId, threadId: thread.id }}
        aria-current={isCurrent ? "page" : undefined}
        title={thread.title}
        onPointerDown={onPress}
        className={cn(
          ROW_LINK,
          "text-[13px] max-lg:text-[15px]",
          // Room for the longest ID, `10A.11A`: on a deep row the status gives way first.
          !isSession && "min-w-16",
          isAsleep && "text-muted-foreground",
          isSession ? (isAsleep ? "font-medium" : "font-semibold") : isCurrent && "font-medium",
        )}
      >
        {/* A session's HEAD is always `HEAD`, so only the nodes below one say their ID. */}
        {isSession || (thread.nodeLabel ?? thread.number) === undefined ? null : (
          <span
            title={numberHint(thread)}
            className="font-mono text-xs font-normal text-muted-foreground"
          >
            {nodeTag(thread)}{" "}
          </span>
        )}
        {thread.title}
        <span className="sr-only">
          , {spokenStatus}
          {isSession && !isTop ? ", session" : ""}
        </span>
      </Link>
      {tasks === undefined ? null : <TaskMark projectId={projectId} tasks={tasks} />}
      {note === undefined && time === undefined ? null : (
        <span
          className={cn(
            "max-w-1/2 min-w-0 truncate pl-2 text-xs tabular-nums",
            note?.isUrgent === true ? "font-medium text-status-attention" : "text-muted-foreground",
          )}
        >
          {note?.text ?? time}
        </span>
      )}
    </li>
  );
}

const taskLabel = (task: TaskRow): string =>
  `${task.closed === null ? "Task" : "Done task"}: ${task.title}`;

/**
 * The row's first task as an icon that opens it: its kind while open, a check once done. `+1`
 * counts the others; the label names them, and Overview links to each.
 */
function TaskMark({ projectId, tasks }: { projectId: string; tasks: ThreadTasks }) {
  const [task, ...others] = tasks;
  const isDone = task.closed !== null;
  const Icon = isDone ? CircleCheckIcon : KIND_ICONS[task.kind];
  const labels = tasks.map(taskLabel);
  return (
    <Link
      to="/p/$projectId/tracker"
      params={{ projectId }}
      search={{ task: task.id }}
      aria-label={labels.join(", ")}
      title={labels.join("\n")}
      // Above the row's link, like the fold button.
      className={cn(
        "relative z-10 ml-1 flex h-5 min-w-5 shrink-0 items-center justify-center gap-0.5 rounded text-micro tabular-nums outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3.5",
        isDone ? "text-status-done" : "text-muted-foreground",
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      {others.length === 0 ? null : <span aria-hidden>+{others.length}</span>}
    </Link>
  );
}

/** The line stays 10 px in, under the middle of the parent's fold button, at any indent. */
function GuideLine({ guide, indent }: { guide: Guide; indent: number }) {
  return (
    <span aria-hidden className="relative h-full shrink-0" style={{ width: indent }}>
      {guide === "pass" ? (
        <span className="absolute inset-y-0 left-2.5 w-px bg-foreground/30" />
      ) : null}
    </span>
  );
}

/** From the parent's line to this row; short when a fold button follows it. */
function Connector({
  isLast,
  isShort,
  indent,
}: {
  isLast: boolean;
  isShort: boolean;
  indent: number;
}) {
  // Up to 2 px before the fold button's column, or across the column a row without one leaves empty.
  const reach = { width: isShort ? Math.max(3, indent - 12) : indent + 4 };
  return (
    <span
      aria-hidden
      className="relative h-full shrink-0"
      style={{ width: isShort ? indent : indent + 20 }}
    >
      {isLast ? (
        <span
          style={reach}
          className="absolute top-0 left-2.5 h-1/2 rounded-bl-lg border-b border-l border-foreground/30"
        />
      ) : (
        <>
          <span className="absolute inset-y-0 left-2.5 w-px bg-foreground/30" />
          <span style={reach} className="absolute top-1/2 left-2.5 h-px bg-foreground/30" />
        </>
      )}
    </span>
  );
}
