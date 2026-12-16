import { Sapling } from "@/lib/icons/sapling";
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
import { useThreads } from "@/features/chat-list/queries";
import { useNow } from "@/features/chat-list/use-now";
import { useTasks } from "@/features/tasks/queries";
import { SearchField } from "@/features/threads/search-field";
import type { TaskPriority } from "@pi-canopy/shared/contract/tasks/task";
import { useNavigate } from "@tanstack/react-router";
import { SearchXIcon } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { SelectionBar } from "./bulk/selection-bar";
import { SeedCard } from "./card/seed-card";
import { NewTaskButton } from "./compose/new-task-dialog";
import { TaskSheet } from "./sheet/task-sheet";
import { TrackerToolbar } from "./toolbar/tracker-toolbar";
import {
  clearTrackerFilters,
  compactTrackerSearch,
  facetCounts,
  filterTrackerRows,
  isFiltered,
  kindSummary,
  pruneSelection,
  sortTrackerRows,
  statusCounts,
  trackerFilter,
  type TrackerSearch,
} from "./tracker-list";

/**
 * The Tracker (tracker spec FR-R1–R12): the project's tasks, filtered by search, state chip and
 * tags, grouped by kind. Rows come from the live `tasks` topic, so the list never refetches.
 * `?task=` opens the task sheet. + New task sits in the top row and in the "No tasks yet" state.
 */
export function TrackerPage({ projectId, search }: { projectId: string; search: TrackerSearch }) {
  const navigate = useNavigate();
  const tasks = useTasks(projectId);
  const all = tasks.data;
  const filter = useMemo(() => trackerFilter(search), [search]);
  const sort = search.sort ?? "newest";
  const now = useNow();
  const threads = useThreads(false).data;
  const threadsById = useMemo(
    () => (threads === undefined ? undefined : new Map(threads.map((t) => [t.id, t]))),
    [threads],
  );

  const view = useMemo(() => {
    if (all === undefined) return undefined;
    return {
      counts: statusCounts(all, filter),
      facets: facetCounts(all, filter),
      rows: sortTrackerRows(filterTrackerRows(all, filter), sort),
      summary: kindSummary(all),
      rowsById: new Map(all.map((row) => [row.id, row])),
      allTags: [...new Set(all.flatMap((row) => row.tags))].toSorted(),
    };
  }, [all, filter, sort]);

  // SP-23: the selection is local state, never in the URL, and keeps only seeds still in view.
  const [rawSelected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const selected = useMemo(
    () => (view === undefined ? rawSelected : pruneSelection(rawSelected, view.rows)),
    [rawSelected, view],
  );
  const toggleSelected = (id: string, on: boolean) =>
    setSelected(() => {
      const next = new Set(selected);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const addTag = (tag: string) =>
    setSearch({ ...search, tag: [...new Set([...filter.tags, tag])] });
  const addPriority = (priority: TaskPriority) =>
    setSearch({ ...search, priority: [...new Set([...filter.priorities, priority])] });
  const selecting = selected.size > 0;
  const selectedRows = view?.rows.filter((row) => selected.has(row.id)) ?? [];

  // SP-24: Escape clears the selection, unless an open menu, dialog or sheet took the key first
  // (Radix marks the Escape it handles with preventDefault).
  useEffect(() => {
    if (!selecting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setSelected(new Set());
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selecting]);

  const setSearch = (next: TrackerSearch, replace = true) =>
    void navigate({
      to: "/p/$projectId/tracker",
      params: { projectId },
      search: compactTrackerSearch(next),
      replace,
    });
  const openTask = (task: string | undefined) => setSearch({ ...search, task }, false);
  const clearFilters = () => setSearch(clearTrackerFilters(search, { resetStatus: true }));
  const filtered = isFiltered(search);

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-3 px-4 py-3">
      <h1 className="sr-only">Seeds</h1>
      <div className="flex items-center gap-2">
        <SearchField
          value={search.q}
          onChange={(next) => setSearch({ ...search, q: next })}
          label="Search tasks"
          placeholder="Search title, slug, tags and body"
          className="min-w-0 flex-1"
        />
        <NewTaskButton
          projectId={projectId}
          className="h-10 shrink-0 max-sm:px-3"
          onCreated={openTask}
        />
      </div>
      {view === undefined ? null : (
        <>
          {selecting ? (
            <SelectionBar
              projectId={projectId}
              rows={selectedRows}
              visibleCount={view.rows.length}
              allTags={view.allTags}
              onSelectAll={() => setSelected(new Set(view.rows.map((row) => row.id)))}
              onClear={() => setSelected(new Set())}
              onDone={(doneIds) =>
                setSelected((current) => {
                  const next = new Set(current);
                  for (const id of doneIds) next.delete(id);
                  return next;
                })
              }
            />
          ) : (
            <TrackerToolbar
              search={search}
              filter={filter}
              counts={view.counts}
              facets={view.facets}
              onSearch={setSearch}
            />
          )}
          {view.summary === "" ? null : (
            <p className="text-sm text-muted-foreground tabular-nums">{view.summary}</p>
          )}
        </>
      )}
      {tasks.error !== null && all === undefined ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn't load tasks</AlertTitle>
          <AlertDescription>
            <p>{tasks.error.message}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void tasks.refetch()}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : view === undefined ? (
        <TrackerSkeleton />
      ) : view.rows.length === 0 ? (
        all !== undefined && all.length > 0 && filtered ? (
          <NoTasksMatch onClear={clearFilters} />
        ) : (
          <NoTasksYet projectId={projectId} onCreated={openTask} />
        )
      ) : (
        <ul
          aria-label="Seeds"
          className="flex flex-col divide-y overflow-hidden rounded-xl border bg-background"
        >
          {view.rows.map((row) => (
            <SeedCard
              key={row.id}
              projectId={projectId}
              row={row}
              rowsById={view.rowsById}
              threadsById={threadsById}
              allTags={view.allTags}
              now={now}
              selected={selected.has(row.id)}
              selecting={selecting}
              onSelect={(on) => toggleSelected(row.id, on)}
              onOpen={() => openTask(row.id)}
              onOpenTask={openTask}
              onTag={addTag}
              onPriority={addPriority}
            />
          ))}
        </ul>
      )}
      <TaskSheet
        projectId={projectId}
        taskId={search.task}
        rows={all}
        onOpenTask={openTask}
        onClose={() => setSearch({ ...search, task: undefined })}
      />
    </div>
  );
}

function TrackerSkeleton() {
  return (
    <ul
      aria-label="Loading tasks"
      aria-busy
      className="flex flex-col divide-y overflow-hidden rounded-xl border"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="flex items-start gap-2.5 px-3 py-1.5">
          <Skeleton className="mt-px size-4 rounded-sm" />
          <div className="flex min-w-0 flex-1 flex-col gap-1 py-px">
            <Skeleton className="h-4 w-56 max-w-[70%]" />
            <Skeleton className="h-3 w-32 max-w-[40%]" />
          </div>
        </li>
      ))}
    </ul>
  );
}

function NoTasksYet({
  projectId,
  onCreated,
}: {
  projectId: string;
  onCreated(taskId: string): void;
}) {
  return (
    <Empty className="rounded-xl border py-12">
      <EmptyHeader>
        <EmptyMedia>
          <Sapling />
        </EmptyMedia>
        <EmptyTitle>No tasks yet</EmptyTitle>
        <EmptyDescription>
          File bugs, questions and features here, or let a chat file them as it works.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <NewTaskButton projectId={projectId} onCreated={onCreated} />
      </EmptyContent>
    </Empty>
  );
}

function NoTasksMatch({ onClear }: { onClear(): void }) {
  return (
    <Empty className="rounded-xl border py-12">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchXIcon />
        </EmptyMedia>
        <EmptyTitle>No tasks match</EmptyTitle>
        <EmptyDescription>Try another search, state or tag.</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" variant="outline" onClick={onClear}>
          Clear filters
        </Button>
      </EmptyContent>
    </Empty>
  );
}
