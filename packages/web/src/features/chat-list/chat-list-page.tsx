import { Sapling } from "@/lib/icons/sapling";
import type { ClosedTreeView } from "@pi-canopy/shared/threads/thread-summary";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { useNavigate } from "@tanstack/react-router";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  NetworkIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchXIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useImproveRoot } from "@/features/improve/queries";
import { useArchiveThread } from "@/features/thread-actions/archive";
import { NewChatDialog } from "@/features/threads/new-thread/new-chat-dialog";
import { OUTCOME_LABEL } from "@/features/tree-close/close-tree";
import { OutcomeChip } from "@/features/tree-close/outcome-chip";
import { useReopenTreeAction } from "@/features/tree-close/queries";
import { SearchField } from "@/features/threads/search-field";
import { BranchChip, PiEngineChip, ThreadStatusChip } from "@/features/threads/status-chip";
import { runsOnPi } from "@pi-canopy/shared/threads/node-id";
import { ArchivedChip } from "@/features/archive/archived-tree";
import { useArchivedRootIds } from "@/features/archive/queries";
import { MetaLine, ThreadRowLayout, type MetaPart } from "@/features/threads/thread-row";
import {
  branchProgress,
  chatListRows,
  chatMeta,
  type ChatsSearch,
  foldedCounts,
} from "./chat-rows";
import { useChatRows } from "./queries";
import { useNow } from "./use-now";

/** Drop empty values, so the URL carries only what is set. */
function compactChatsSearch(search: ChatsSearch): ChatsSearch {
  const q = search.q?.trim() === "" ? undefined : search.q;
  return {
    ...(q === undefined ? {} : { q }),
    ...(search.archived === true ? { archived: true } : {}),
  };
}

/** The row's accessible name: the full title, then the status and the meta line. */
function rowLabel(row: ChatRow, meta: readonly string[], archived: boolean): string {
  const closed = closedRoot(row);
  return [
    row.title,
    ...(closed === undefined ? [] : [`Closed: ${OUTCOME_LABEL[closed.outcome]}`]),
    ...(archived ? ["Archived, read-only"] : []),
    formatThreadStatus(row.status),
    ...meta,
  ].join(", ");
}

/** The row's `closed` when it is the closed tree's root HEAD, the row Closed & archived lists. */
function closedRoot(row: ChatRow): ClosedTreeView | undefined {
  return row.closed?.rootId === row.id ? row.closed : undefined;
}

/**
 * Chats (tracker spec FR-C1–C4): the project's graph threads as one list, newest activity first.
 * The top row is the title search and + New chat; archived threads and closed trees sit behind the
 * Closed & archived toggle, a closed root with its outcome chip and Reopen.
 * Improve drivers live on the Improve page, not here.
 */
export function ChatListPage({ search }: { search: ChatsSearch }) {
  const navigate = useNavigate();
  const archived = search.archived === true;
  const chats = useChatRows({ archived });
  const improveRoot = useImproveRoot();
  const allRows = chats.data;
  const now = useNow();
  const rows = useMemo(
    () =>
      allRows === undefined
        ? []
        : chatListRows(allRows, { q: search.q, archived, improveRootId: improveRoot.data }),
    [allRows, search.q, archived, improveRoot.data],
  );
  const branches = useMemo(() => branchProgress(allRows ?? []), [allRows]);
  const folded = useMemo(() => foldedCounts(allRows ?? []), [allRows]);
  const [creating, setCreating] = useState(false);

  const setSearch = (next: ChatsSearch) =>
    void navigate({
      from: "/p/$projectId",
      to: "/p/$projectId/chats",
      search: compactChatsSearch(next),
      replace: true,
    });
  const searching = (search.q ?? "").trim() !== "";

  const archive = useArchiveThread();
  const archivedRoots = useArchivedRootIds();
  const showInGraph = (row: ChatRow) =>
    void navigate({
      from: "/p/$projectId",
      to: "/p/$projectId/r/$rootId",
      params: { rootId: row.rootId },
      search: { focus: row.id },
    });

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-3 px-4 py-3">
      {/* The app bar shows the page name; screen readers still get a heading to land on. */}
      <h1 className="sr-only">Threads</h1>
      <div className="flex items-center gap-2">
        <SearchField
          value={search.q}
          onChange={(q) => setSearch({ ...search, q })}
          label="Search chats"
          placeholder="Search chats by title"
          className="min-w-0 flex-1"
        />
        <Button
          type="button"
          className="h-10 shrink-0 max-sm:px-3"
          onClick={() => setCreating(true)}
        >
          <PlusIcon data-icon="inline-start" />
          New chat
        </Button>
      </div>
      <div className="flex">
        <Toggle
          variant="outline"
          size="sm"
          pressed={archived}
          onPressedChange={(pressed) =>
            setSearch({ ...search, ...(pressed ? { archived: true } : { archived: undefined }) })
          }
          className="pointer-coarse:h-9"
        >
          <ArchiveIcon />
          Closed & archived
        </Toggle>
      </div>
      {/* The page scrolls, not this box: an inner scroller with no height cap only swallows the wheel. */}
      <div className="flex flex-col overflow-hidden rounded-xl border bg-background">
        {chats.error !== null ? (
          <Alert variant="destructive" className="m-4 w-auto">
            <AlertTitle>Couldn't load chats</AlertTitle>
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
        ) : allRows === undefined ? (
          <ChatsSkeleton />
        ) : rows.length === 0 ? (
          searching ? (
            <NoChatsMatch onClear={() => setSearch({ ...search, q: undefined })} />
          ) : archived ? (
            <NoArchivedChats />
          ) : (
            <NoChatsYet onNewChat={() => setCreating(true)} />
          )
        ) : (
          <ul aria-label="Threads" className="flex flex-col gap-px p-1.5">
            {rows.map((row) => {
              const meta = chatMeta(row, {
                branches: row.kind === "head" ? branches.get(row.id) : undefined,
                now,
                folded: folded.get(row.id),
              });
              const closed = closedRoot(row);
              return (
                <ThreadRowLayout
                  key={row.id}
                  shortId={row.shortId}
                  title={row.title}
                  rootId={row.rootId}
                  threadId={row.id}
                  label={rowLabel(row, meta, archivedRoots.has(row.id))}
                  badge={
                    row.kind !== "head" ? (
                      <BranchChip />
                    ) : closed !== undefined ? (
                      <OutcomeChip closed={closed} />
                    ) : archivedRoots.has(row.id) ? (
                      <ArchivedChip />
                    ) : runsOnPi(row.id) ? (
                      <PiEngineChip />
                    ) : undefined
                  }
                  meta={<MetaLine parts={metaParts(meta)} />}
                  status={
                    <ThreadStatusChip
                      status={row.status}
                      sleep={row.sleep}
                      className="whitespace-nowrap"
                    />
                  }
                  actions={
                    <>
                      {closed === undefined ? (
                        <RowArchiveButton
                          title={row.title}
                          archived={row.archived === true}
                          onToggle={() => archive(row, row.archived !== true)}
                        />
                      ) : (
                        <RowReopenButton threadId={row.id} title={row.title} />
                      )}
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-lg"
                            aria-label={`Show ${row.title} in graph`}
                            className="size-11 text-muted-foreground"
                            onClick={() => showInGraph(row)}
                          >
                            <NetworkIcon />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>Show in graph</TooltipContent>
                      </Tooltip>
                    </>
                  }
                />
              );
            })}
          </ul>
        )}
      </div>
      <NewChatDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

/** A row's Archive, or Unarchive in the Closed & archived view: one click, with Undo in the toast. */
function RowArchiveButton({
  title,
  archived,
  onToggle,
}: {
  title: string;
  archived: boolean;
  onToggle: () => void;
}) {
  const label = archived ? "Unarchive" : "Archive";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={`${label} ${title}`}
          className="size-11 text-muted-foreground"
          onClick={onToggle}
        >
          {archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A closed root's Reopen (`POST /threads/:id/reopen-tree`): it unarchives only that way. */
function RowReopenButton({ threadId, title }: { threadId: string; title: string }) {
  const { reopen, pending } = useReopenTreeAction();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          aria-label={`Reopen ${title}`}
          className="size-11 text-muted-foreground"
          disabled={pending}
          onClick={() => reopen({ threadId, title })}
        >
          <RotateCcwIcon />
        </Button>
      </TooltipTrigger>
      <TooltipContent>Reopen</TooltipContent>
    </Tooltip>
  );
}

function metaParts(meta: readonly string[]): MetaPart[] {
  return meta.map((text, index) => ({
    key: `m${index}`,
    node: <span aria-hidden>{text}</span>,
  }));
}

/** Rows of the same height as the real ones, so the list doesn't jump when it loads. */
function ChatsSkeleton() {
  return (
    <ul aria-label="Loading chats" aria-busy className="flex flex-col gap-px p-1.5">
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="flex min-h-14 items-center gap-2 px-3 py-2.5">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-48 max-w-[60%]" />
            <Skeleton className="h-3 w-32 max-w-[40%]" />
          </div>
          <Skeleton className="ml-auto hidden h-5 w-20 rounded-full md:block" />
        </li>
      ))}
    </ul>
  );
}

function NoChatsYet({ onNewChat }: { onNewChat(): void }) {
  return (
    <Empty className="py-12">
      <EmptyHeader>
        <EmptyMedia>
          <Sapling />
        </EmptyMedia>
        <EmptyTitle>No chats yet</EmptyTitle>
        <EmptyDescription>
          Start a chat on a git repo. Branches you fork from it show up here too.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" onClick={onNewChat}>
          <PlusIcon data-icon="inline-start" />
          New chat
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function NoChatsMatch({ onClear }: { onClear(): void }) {
  return (
    <Empty className="py-12">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchXIcon />
        </EmptyMedia>
        <EmptyTitle>No chats match</EmptyTitle>
        <EmptyDescription>Try another search.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" variant="outline" onClick={onClear}>
          Show all chats
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function NoArchivedChats() {
  return (
    <Empty className="py-12">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ArchiveIcon />
        </EmptyMedia>
        <EmptyTitle>Nothing closed or archived</EmptyTitle>
        <EmptyDescription>Chats you archive and trees you close show up here.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
