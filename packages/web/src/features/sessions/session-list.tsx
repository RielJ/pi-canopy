import { Button } from "@/components/ui/button";
import { useChatRows } from "@/features/chat-list/queries";
import { useImproveRoot } from "@/features/improve/queries";
import { SleepGlyph, StatusGlyph, type StatusTone } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { Link } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronRightIcon, HistoryIcon, PlusIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { sessionGroups, type FoldChoices, type Guide, type SessionRow } from "./session-rows";

const TONE_TEXT: Record<StatusTone, string> = {
  running: "text-status-running",
  attention: "text-status-attention",
  done: "text-status-done",
  failed: "text-status-failed",
  neutral: "text-status-neutral",
};

const ROW = "relative flex h-8 items-center rounded-md pr-2.5 pl-2 max-lg:h-12 max-lg:pr-3";
const CURRENT_ROW =
  "bg-primary/14 before:absolute before:left-0 before:h-4 before:w-[3px] before:rounded-full before:bg-primary";
const HEADER_BUTTON = "text-muted-foreground pointer-coarse:size-11";

/**
 * The project's open sessions, each with its agents below it (SE-3). The left column of Terminals,
 * or its whole page on a phone. History opens All sessions, + a new one.
 */
export function SessionList({
  projectId,
  currentId,
  isNew = false,
}: {
  projectId: string;
  /** The thread on screen, session or agent. */
  currentId: string | undefined;
  /** A new session is on screen: it gets the first row before it exists. */
  isNew?: boolean;
}) {
  const chats = useChatRows({ archived: false });
  const hiddenRootId = useImproveRoot().data;
  const [folds, setFolds] = useState<FoldChoices>(new Map());
  const groups = useMemo(
    () => sessionGroups(chats.data ?? [], { currentId, folds, hiddenRootId }),
    [chats.data, currentId, folds, hiddenRootId],
  );

  return (
    <nav aria-label="Sessions" className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-1 border-b pr-3 pl-4.5 max-lg:h-12 max-lg:pr-2">
        <h2 className="flex-1 text-sm text-muted-foreground">Sessions</h2>
        <Button asChild variant="ghost" size="icon" className={HEADER_BUTTON}>
          <Link to="/p/$projectId/terminal/all" params={{ projectId }} aria-label="All sessions">
            <HistoryIcon aria-hidden />
          </Link>
        </Button>
        <Button asChild variant="ghost" size="icon" className={HEADER_BUTTON}>
          <Link to="/p/$projectId/terminal/new" params={{ projectId }} aria-label="New session">
            <PlusIcon aria-hidden />
          </Link>
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        {chats.isError ? (
          <div role="alert" className="flex flex-col items-start gap-2 p-2.5 text-sm">
            <p className="text-destructive">Couldn't load sessions: {chats.error.message}</p>
            <Button size="sm" variant="outline" onClick={() => void chats.refetch()}>
              Try again
            </Button>
          </div>
        ) : chats.data !== undefined && groups.length === 0 && !isNew ? (
          <p className="p-2.5 text-sm text-muted-foreground">No open sessions.</p>
        ) : (
          <ul className="flex flex-col gap-2 max-lg:gap-1">
            {isNew ? (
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
                  {group.rows.map((row) => (
                    <SessionRowView
                      key={row.thread.id}
                      projectId={projectId}
                      row={row}
                      isCurrent={row.thread.id === currentId}
                      onFold={(isOpen) =>
                        setFolds((current) => new Map(current).set(row.thread.id, isOpen))
                      }
                    />
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </nav>
  );
}

function SessionRowView({
  projectId,
  row,
  isCurrent,
  onFold,
}: {
  projectId: string;
  row: SessionRow;
  isCurrent: boolean;
  onFold: (isOpen: boolean) => void;
}) {
  const { thread, depth, isOpen, note, tone } = row;
  const isSession = depth === 0;
  const isAsleep = thread.sleep === "asleep" && tone === "neutral";
  const spokenStatus =
    isAsleep && thread.status.kind === "idle" ? "Asleep" : formatThreadStatus(thread.status);
  return (
    <li className={cn(ROW, isCurrent ? CURRENT_ROW : "hover:bg-muted/60")}>
      {row.guides.map((guide, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- a guide is its level
        <GuideLine key={index} guide={guide} />
      ))}
      {isSession ? null : <Connector isLast={row.isLast} isShort={isOpen !== undefined} />}
      {isOpen === undefined ? (
        isSession ? (
          <span aria-hidden className="w-5 shrink-0" />
        ) : null
      ) : (
        <button
          type="button"
          aria-expanded={isOpen}
          aria-label={`Agents of ${thread.title}`}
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
        // The link covers the row, so a click beside the title opens it too.
        className={cn(
          "min-w-0 flex-1 truncate pl-1 text-[13px] leading-5 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-3 focus-visible:after:ring-ring/50 max-lg:text-[15px]",
          isAsleep && "text-muted-foreground",
          isSession ? (isAsleep ? "font-medium" : "font-semibold") : isCurrent && "font-medium",
        )}
      >
        {thread.title}
        <span className="sr-only">, {spokenStatus}</span>
      </Link>
      {note === undefined ? null : (
        <span
          className={cn(
            "shrink-0 pl-2 text-xs whitespace-nowrap tabular-nums",
            note.isUrgent ? "font-medium text-status-attention" : "text-muted-foreground",
          )}
        >
          {note.text}
        </span>
      )}
    </li>
  );
}

function GuideLine({ guide }: { guide: Guide }) {
  return (
    <span aria-hidden className="relative h-full w-5 shrink-0">
      {guide === "pass" ? (
        <span className="absolute inset-y-0 left-2.5 w-px bg-foreground/30" />
      ) : null}
    </span>
  );
}

/** From the parent's line to this row; short when a fold button follows it. */
function Connector({ isLast, isShort }: { isLast: boolean; isShort: boolean }) {
  const reach = isShort ? "w-2" : "w-6";
  return (
    <span aria-hidden className={cn("relative h-full shrink-0", isShort ? "w-5" : "w-10")}>
      {isLast ? (
        <span
          className={cn(
            "absolute top-0 left-2.5 h-1/2 rounded-bl-lg border-b border-l border-foreground/30",
            reach,
          )}
        />
      ) : (
        <>
          <span className="absolute inset-y-0 left-2.5 w-px bg-foreground/30" />
          <span className={cn("absolute top-1/2 left-2.5 h-px bg-foreground/30", reach)} />
        </>
      )}
    </span>
  );
}
