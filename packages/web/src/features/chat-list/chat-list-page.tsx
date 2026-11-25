import type { TrackerRow } from "@pi-canopy/shared/api/views";
import { formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { useNavigate } from "@tanstack/react-router";
import { ArrowDownUpIcon, MessagesSquareIcon, NetworkIcon, PlusIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CreateRootDialog } from "@/features/chat-list/create-root-dialog";
import { activeFilterCount, tagOptions, type ThreadFilter } from "@/features/graph/filter/filter";
import { GraphFilter } from "@/features/graph/filter/graph-filter";
import { NoThreadsMatch } from "@/features/graph/graph-empty";
import { GraphToolbar } from "@/features/graph/toolbar/graph-toolbar";
import { useRoots } from "@/features/threads/queries";
import { SearchField } from "@/features/threads/search-field";
import { BranchChip, ThreadStatusChip } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import { MetaLine, ThreadRowLayout, type MetaPart } from "@/features/threads/thread-row";
import {
  CHAT_SORT_LABEL,
  CHAT_SORTS,
  chatMeta,
  DEFAULT_CHAT_SORT,
  filterChatRows,
  sortChatRows,
  type ChatsSearch,
  type ChatSort,
} from "./chat-rows";
import { useChatRows } from "./queries";
import { useNow } from "./use-now";

/** How long a row stays highlighted after a `waits on` link jumps to it. */
const HIGHLIGHT_MS = 2_000;

/** Drop empty values, so the URL carries only what is set (as the graph's `compactSearch`). */
function compactChatsSearch(search: ChatsSearch): ChatsSearch {
  const q = search.q?.trim() === "" ? undefined : search.q;
  const list = <T,>(values: readonly T[] | undefined) =>
    values === undefined || values.length === 0 ? undefined : values;
  const status = list(search.status);
  const mode = list(search.mode);
  const tag = list(search.tag);
  return {
    ...(q === undefined ? {} : { q }),
    ...(status === undefined ? {} : { status }),
    ...(mode === undefined ? {} : { mode }),
    ...(search.hideSettled === true ? { hideSettled: true } : {}),
    ...(tag === undefined ? {} : { tag }),
    ...(search.root === undefined ? {} : { root: search.root }),
    ...(search.sort === undefined || search.sort === DEFAULT_CHAT_SORT
      ? {}
      : { sort: search.sort }),
  };
}

/** The row's accessible name: the full title, then the status and the meta line. */
function rowLabel(row: TrackerRow, meta: readonly string[]): string {
  return [
    row.title,
    formatThreadStatus(row.status),
    ...meta,
    ...(row.waitsOn.length > 0 ? [`waits on ${row.waitsOn.join(", ")}`] : []),
  ].join(", ");
}

/**
 * Chats (FR-33, W11.1): every thread as one list, one root or all, newest activity first. The
 * search, filter, root and sort live in the URL; the filter keys match the graph's, so the Graph
 * and Chats links carry them over.
 */
export function ChatListPage({ search }: { search: ChatsSearch }) {
  const navigate = useNavigate();
  const { root: rootId, sort = DEFAULT_CHAT_SORT, ...filter } = search;
  const roots = useRoots();
  // Archived threads come back only when asked; the "Archived" status group asks.
  const archived = filter.status?.includes("archived") ?? false;
  const chats = useChatRows({ rootId, archived });
  const allRows = chats.data;
  const now = useNow();
  const rows = useMemo(
    () => (allRows === undefined ? [] : sortChatRows(filterChatRows(allRows, filter), sort)),
    // `filter` is a fresh object each render; its fields are what change.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [allRows, sort, filter.q, filter.status, filter.mode, filter.hideSettled, filter.tag],
  );
  const tags = useMemo(() => tagOptions(allRows ?? []), [allRows]);
  const [creating, setCreating] = useState(false);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (highlighted === null) return;
    const timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlighted]);

  const setSearch = (next: ChatsSearch) =>
    void navigate({
      from: "/p/$projectId",
      to: "/p/$projectId/chats",
      search: compactChatsSearch(next),
      replace: true,
    });
  const setFilter = (next: ThreadFilter) => setSearch({ ...next, root: rootId, sort });
  const clearFilter = () => setFilter({});

  const currentRootTitle =
    rootId === undefined ? undefined : allRows?.find((row) => row.rootId === rootId)?.rootTitle;
  const rootMissing =
    rootId !== undefined &&
    roots.data !== undefined &&
    !roots.data.some((root) => root.id === rootId);

  /** `waits on` jumps to the row it names; a row the filter hides says so instead. */
  const jumpTo = (shortId: string) => {
    const target = listRef.current?.querySelector<HTMLElement>(
      `[data-short-id="${CSS.escape(shortId)}"]`,
    );
    if (target === null || target === undefined) {
      const known = allRows?.some((row) => row.shortId === shortId) ?? false;
      toast(known ? `${shortId} is hidden by the filter.` : `${shortId} isn't in this list.`, {
        action: known ? { label: "Clear filter", onClick: clearFilter } : undefined,
      });
      return;
    }
    // jsdom has no `matchMedia`; there the jump is instant.
    const smooth =
      typeof window.matchMedia === "function" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ block: "nearest", behavior: smooth ? "smooth" : "auto" });
    target.querySelector<HTMLElement>("a[data-row]")?.focus({ preventScroll: true });
    setHighlighted(shortId);
  };

  const showInGraph = (row: TrackerRow) =>
    void navigate({
      from: "/p/$projectId",
      to: "/p/$projectId/r/$rootId",
      params: { rootId: row.rootId },
      search: { ...filter, focus: row.id },
    });

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-3 px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-balance">Chats</h1>
        <Button type="button" onClick={() => setCreating(true)}>
          <PlusIcon data-icon="inline-start" />
          New chat
        </Button>
      </div>
      {/* The graph's toolbar fills the row with its root select; here it sizes to the root's name. */}
      <div className="[&_[data-slot=select-trigger]]:max-w-64 [&_[data-slot=select-trigger]]:flex-initial">
        <GraphToolbar
          rootId={rootId}
          roots={roots.data}
          currentRootTitle={currentRootTitle}
          rootMissing={rootMissing}
          onSelectRoot={(root) => setSearch({ ...search, root })}
          onRootCreated={(id) =>
            void navigate({
              from: "/p/$projectId",
              to: "/p/$projectId/r/$rootId",
              params: { rootId: id },
            })
          }
        >
          <SortMenu sort={sort} onChange={(next) => setSearch({ ...search, sort: next })} />
          <GraphFilter filter={filter} tags={tags} titleSearch={false} onChange={setFilter} />
        </GraphToolbar>
      </div>
      <SearchField
        value={filter.q}
        onChange={(q) => setFilter({ ...filter, q })}
        label="Search chats"
        placeholder="Search chats by title"
      />
      <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border bg-background">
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
          allRows.length > 0 && activeFilterCount(filter) > 0 ? (
            <NoThreadsMatch onClear={clearFilter} />
          ) : (
            <NoChatsYet onNewChat={() => setCreating(true)} />
          )
        ) : (
          <div className="min-h-0 overflow-y-auto overscroll-contain">
            <ul ref={listRef} aria-label="Chats" className="flex flex-col gap-px p-1.5">
              {rows.map((row) => {
                const meta = chatMeta(row, { showRoot: rootId === undefined, now });
                return (
                  <ThreadRowLayout
                    key={row.id}
                    shortId={row.shortId}
                    title={row.title}
                    rootId={row.rootId}
                    threadId={row.id}
                    label={rowLabel(row, meta)}
                    badge={row.kind === "head" ? undefined : <BranchChip />}
                    highlighted={highlighted === row.shortId}
                    meta={
                      meta.length + row.waitsOn.length === 0 ? undefined : (
                        <MetaLine parts={metaParts(row, meta, jumpTo)} />
                      )
                    }
                    status={<ThreadStatusChip status={row.status} className="whitespace-nowrap" />}
                    actions={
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
                    }
                  />
                );
              })}
            </ul>
          </div>
        )}
      </div>
      <CreateRootDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

/** Root title and tags as text, then `waits on` with one link per short id. */
function metaParts(
  row: TrackerRow,
  meta: readonly string[],
  jumpTo: (shortId: string) => void,
): MetaPart[] {
  const parts: MetaPart[] = meta.map((text, index) => ({
    key: `m${index}`,
    node: (
      <span aria-hidden dir="auto">
        {text}
      </span>
    ),
  }));
  if (row.waitsOn.length === 0) return parts;
  return [
    ...parts,
    {
      key: "waits",
      node: (
        <>
          <span aria-hidden>waits on </span>
          {row.waitsOn.map((shortId, index) => (
            <span key={shortId}>
              {index > 0 ? <span aria-hidden>, </span> : null}
              <button
                type="button"
                aria-label={`Go to ${shortId}`}
                className={cn(
                  "relative z-10 rounded-sm font-mono text-foreground underline decoration-muted-foreground/50 underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
                  // A 24 px target (WCAG 2.5.8), 44 px tall on touch. The negative margin keeps the
                  // 16 px line, so the row does not grow; the meta line's padding stops the clip.
                  "-my-1 inline-flex min-h-6 min-w-6 items-center justify-center px-0.5",
                  "pointer-coarse:-my-3.5 pointer-coarse:min-h-11",
                )}
                onClick={() => jumpTo(shortId)}
              >
                {shortId}
              </button>
            </span>
          ))}
        </>
      ),
    },
  ];
}

function SortMenu({ sort, onChange }: { sort: ChatSort; onChange(sort: ChatSort): void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-lg"
          aria-label={`Sort: ${CHAT_SORT_LABEL[sort]}`}
          title="Sort"
          className="size-10 shrink-0 bg-card"
        >
          <ArrowDownUpIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={sort}
          onValueChange={(value) => {
            const next = CHAT_SORTS.find((option) => option === value);
            if (next !== undefined) onChange(next);
          }}
        >
          {CHAT_SORTS.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {CHAT_SORT_LABEL[option]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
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
        <EmptyMedia variant="icon">
          <MessagesSquareIcon />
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
