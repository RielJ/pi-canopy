import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ArchivedChip } from "@/features/archive/archived-tree";
import { useArchivedRootIds } from "@/features/archive/queries";
import { useChatRows } from "@/features/chat-list/queries";
import { useNow } from "@/features/chat-list/use-now";
import { useImproveRoot } from "@/features/improve/queries";
import { useArchiveThread } from "@/features/thread-actions/archive";
import { SearchField } from "@/features/threads/search-field";
import { BranchChip, ThreadStatusChip } from "@/features/threads/status-chip";
import { OUTCOME_LABEL } from "@/features/tree-close/close-tree";
import { OutcomeChip } from "@/features/tree-close/outcome-chip";
import { useReopenTreeAction } from "@/features/tree-close/queries";
import { errorMessage } from "@/lib/api/errors";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import type { SavedSessionView } from "@pi-canopy/shared/tree/saved-sessions";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArchiveIcon, ArchiveRestoreIcon, RotateCcwIcon } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { toast } from "sonner";
import {
  agentsLabel,
  type AllSessionsSearch,
  type ListedSession,
  listedSaved,
  listedSessions,
  savedMeta,
  savedTitle,
  sessionMeta,
} from "./all-rows";
import { useResumeSession, useSavedSessions } from "./saved-queries";

const LIST = "flex flex-col divide-y overflow-hidden rounded-xl border";
const ROW =
  "relative flex min-h-15 items-center gap-3 py-2 pr-2 pl-3.5 hover:bg-muted/40 has-[[data-row]:focus-visible]:ring-3 has-[[data-row]:focus-visible]:ring-ring/50 has-[[data-row]:focus-visible]:ring-inset";
/** The title covers its row, so a click anywhere but on an action opens it. */
const ROW_TITLE =
  "min-w-0 truncate text-start text-sm font-medium outline-none after:absolute after:inset-0 after:content-['']";

/**
 * All sessions (SE-3): every open session of the project, or the archived ones, with a search over
 * their titles and their agents'. Below them, the sessions pi saved outside canopy.
 */
export function AllSessionsPage({
  projectId,
  search,
}: {
  projectId: string;
  search: AllSessionsSearch;
}) {
  const navigate = useNavigate();
  const archived = search.archived === true;
  const chats = useChatRows({ archived });
  const hiddenRootId = useImproveRoot().data;
  const archivedRoots = useArchivedRootIds();
  const now = useNow();
  const sessions = useMemo(
    () => listedSessions(chats.data ?? [], { q: search.q, archived, hiddenRootId }),
    [chats.data, search.q, archived, hiddenRootId],
  );
  const setSearch = ({ q, archived: isArchived }: AllSessionsSearch) =>
    void navigate({
      to: "/p/$projectId/terminal/all",
      params: { projectId },
      search: {
        ...(q === undefined ? {} : { q }),
        ...(isArchived === true ? { archived: true } : {}),
      },
      replace: true,
    });

  let body: ReactNode;
  if (chats.isError) {
    body = (
      <Alert variant="destructive">
        <AlertTitle>Couldn't load sessions</AlertTitle>
        <AlertDescription>
          <p>{chats.error.message}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            disabled={chats.isFetching}
            onClick={() => void chats.refetch()}
          >
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  } else if (chats.data === undefined) {
    body = <LoadingRows />;
  } else if (sessions.length === 0) {
    body = (
      <p className="text-sm text-muted-foreground">
        {search.q !== undefined
          ? "No sessions match."
          : archived
            ? "Nothing archived. Sessions you archive or close show up here."
            : "No open sessions."}
      </p>
    );
  } else {
    body = (
      <ul aria-labelledby="all-sessions-title" className={LIST}>
        {sessions.map((session) => (
          <SessionItem
            key={session.thread.id}
            projectId={projectId}
            session={session}
            isReadOnly={archivedRoots.has(session.thread.id)}
            now={now}
          />
        ))}
      </ul>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 pt-8 pb-6 max-lg:pt-4">
      <div className="flex items-center gap-2">
        <SearchField
          value={search.q}
          onChange={(q) => setSearch({ ...search, q })}
          label="Search sessions"
          placeholder="Search sessions and agents"
          className="h-8 min-w-0 flex-1 pointer-coarse:h-11"
        />
        <Toggle
          variant="outline"
          size="sm"
          pressed={archived}
          onPressedChange={(pressed) =>
            setSearch({
              ...(search.q === undefined ? {} : { q: search.q }),
              ...(pressed ? { archived: true } : {}),
            })
          }
          className="h-8 pointer-coarse:h-11"
        >
          Archived
        </Toggle>
      </div>
      <h1 id="all-sessions-title" className="text-base font-semibold">
        {archived ? "Archived sessions" : "All sessions"}
      </h1>
      {body}
      {archived ? null : <SavedByPi projectId={projectId} q={search.q} now={now} />}
    </div>
  );
}

function SessionItem({
  projectId,
  session,
  isReadOnly,
  now,
}: {
  projectId: string;
  session: ListedSession;
  isReadOnly: boolean;
  now: number;
}) {
  const { thread, shown, agentCount } = session;
  const archive = useArchiveThread();
  const { reopen, pending } = useReopenTreeAction();
  const closed = thread.closed?.rootId === thread.id ? thread.closed : undefined;
  const isAgent = thread.id !== thread.rootId;
  const meta = sessionMeta(session, now);
  const label = [
    thread.title,
    ...(closed === undefined ? [] : [`Closed: ${OUTCOME_LABEL[closed.outcome]}`]),
    ...(isReadOnly ? ["Archived, read-only"] : []),
    ...(isAgent ? ["Agent"] : []),
    ...(agentCount === 0 ? [] : [agentsLabel(agentCount)]),
    shown.sleep === "asleep" && shown.status.kind === "idle"
      ? "Asleep"
      : formatThreadStatus(shown.status),
    ...meta,
  ].join(", ");
  const status = (
    <ThreadStatusChip status={shown.status} sleep={shown.sleep} className="whitespace-nowrap" />
  );
  return (
    <li className={ROW}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <Link
            to="/p/$projectId/r/$rootId/t/$threadId"
            params={{ projectId, rootId: thread.rootId, threadId: thread.id }}
            data-row=""
            aria-label={label}
            title={thread.title}
            dir="auto"
            className={ROW_TITLE}
          >
            {thread.title}
          </Link>
          <span aria-hidden className="flex shrink-0 gap-1.5">
            {isAgent ? <BranchChip /> : null}
            {agentCount === 0 ? null : <Badge variant="secondary">{agentsLabel(agentCount)}</Badge>}
            {closed !== undefined ? (
              <OutcomeChip closed={closed} />
            ) : isReadOnly ? (
              <ArchivedChip />
            ) : null}
          </span>
        </div>
        <p aria-hidden className="truncate text-small text-muted-foreground tabular-nums">
          {meta.join(" · ")}
        </p>
        <div className="flex pt-1 sm:hidden">{status}</div>
      </div>
      <div className="hidden shrink-0 sm:flex">{status}</div>
      {closed !== undefined ? (
        <RowAction
          label="Reopen"
          title={thread.title}
          disabled={pending}
          onClick={() => reopen({ threadId: thread.id, title: thread.title })}
        >
          <RotateCcwIcon />
        </RowAction>
      ) : (
        <RowAction
          label={thread.archived ? "Unarchive" : "Archive"}
          title={thread.title}
          onClick={() => archive(thread, !thread.archived)}
        >
          {thread.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
        </RowAction>
      )}
    </li>
  );
}

function RowAction({
  label,
  title,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  title: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`${label} ${title}`}
          disabled={disabled}
          onClick={onClick}
          className="relative z-10 shrink-0 text-muted-foreground pointer-coarse:size-11"
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Sessions a pi in a terminal saved in this project's folder. Opening one makes it a session. */
function SavedByPi({
  projectId,
  q,
  now,
}: {
  projectId: string;
  q: string | undefined;
  now: number;
}) {
  const saved = useSavedSessions(projectId);
  const resume = useResumeSession(projectId);
  const navigate = useNavigate();
  const rows = useMemo(() => listedSaved(saved.data ?? [], q), [saved.data, q]);
  if (saved.isError) {
    return (
      <p role="alert" className="text-sm text-destructive">
        Sessions saved by pi didn't load: {errorMessage(saved.error)}
      </p>
    );
  }
  if (rows.length === 0) return null;
  const open = (session: SavedSessionView) =>
    resume.mutate(session.savedId, {
      onSuccess: ({ tree }) =>
        void navigate({
          to: "/p/$projectId/r/$rootId/t/$threadId",
          params: { projectId, rootId: tree.id, threadId: tree.id },
        }),
      onError: (error) => void toast.error(errorMessage(error)),
    });
  return (
    <section aria-labelledby="saved-title" className="flex flex-col gap-4 pt-2">
      <h2 id="saved-title" className="text-base font-semibold">
        Saved by pi
      </h2>
      <ul aria-labelledby="saved-title" className={LIST}>
        {rows.map((session) => (
          <li key={session.savedId} className={ROW}>
            <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
              <button
                type="button"
                data-row=""
                dir="auto"
                disabled={resume.isPending}
                onClick={() => open(session)}
                className={`${ROW_TITLE} max-w-full`}
              >
                {savedTitle(session)}
              </button>
              <p className="max-w-full truncate text-small text-muted-foreground tabular-nums">
                {savedMeta(session, now).join(" · ")}
                {session.isBusy ? (
                  <span className="text-status-attention"> · open in a terminal</span>
                ) : null}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function LoadingRows() {
  return (
    <ul aria-label="Loading sessions" aria-busy className={LIST}>
      {Array.from({ length: 5 }, (_, index) => (
        <li key={index} className="flex min-h-15 flex-col justify-center gap-2 px-3.5">
          <Skeleton className="h-4 w-48 max-w-[60%]" />
          <Skeleton className="h-3 w-32 max-w-[40%]" />
        </li>
      ))}
    </ul>
  );
}
