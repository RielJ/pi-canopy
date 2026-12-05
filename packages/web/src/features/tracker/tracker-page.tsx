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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useTasks } from "@/features/tasks/queries";
import { SearchField } from "@/features/threads/search-field";
import { useNavigate } from "@tanstack/react-router";
import { SearchXIcon } from "lucide-react";
import { useMemo } from "react";
import { NewTaskButton } from "./compose/new-task-dialog";
import { TaskSheet } from "./sheet/task-sheet";
import { TrackerTaskRow } from "./task-row";
import {
  clearTrackerFilters,
  compactTrackerSearch,
  facetCounts,
  filterTrackerRows,
  isFiltered,
  kindSummary,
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

  const view = useMemo(() => {
    if (all === undefined) return undefined;
    return {
      counts: statusCounts(all, filter),
      facets: facetCounts(all, filter),
      rows: sortTrackerRows(filterTrackerRows(all, filter), sort),
      summary: kindSummary(all),
    };
  }, [all, filter, sort]);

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
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-3 px-4 py-3">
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
          {view.summary === "" ? null : (
            <p className="text-sm text-muted-foreground tabular-nums">{view.summary}</p>
          )}
          {/* One row that scrolls sideways on a phone rather than wrapping into a wall of chips. */}
          <div className="-mx-4 flex flex-col gap-2 overflow-x-auto overscroll-x-contain px-4 [scrollbar-width:none]">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              spacing={1}
              aria-label="Status"
              value={filter.status}
              onValueChange={(value) => {
                if (value === "open") setSearch({ ...search, status: undefined });
                if (value === "closed") setSearch({ ...search, status: "closed" });
              }}
            >
              <ToggleGroupItem value="open" className="tabular-nums">
                Open <span className="text-muted-foreground">{view.counts.open}</span>
              </ToggleGroupItem>
              <ToggleGroupItem value="closed" className="tabular-nums">
                Closed <span className="text-muted-foreground">{view.counts.closed}</span>
              </ToggleGroupItem>
            </ToggleGroup>
            {view.facets.tags.length === 0 ? null : (
              <ToggleGroup
                type="multiple"
                variant="outline"
                size="sm"
                spacing={1}
                aria-label="Tags"
                value={[...filter.tags]}
                onValueChange={(tag) => setSearch({ ...search, tag })}
              >
                {view.facets.tags.map(({ tag, count }) => (
                  <ToggleGroupItem
                    key={tag}
                    value={tag}
                    aria-label={`#${tag}, ${count}`}
                    className="tabular-nums"
                  >
                    #{tag}
                    <span aria-hidden className="text-muted-foreground">
                      · {count}
                    </span>
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          </div>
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
          className="flex flex-col gap-px overflow-hidden rounded-xl border bg-background p-1.5"
        >
          {view.rows.map((row) => (
            <TrackerTaskRow
              key={row.id}
              projectId={projectId}
              row={row}
              onOpen={() => openTask(row.id)}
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
      className="flex flex-col gap-px rounded-xl border p-1.5"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="flex min-h-14 items-center gap-3 px-3 py-2.5">
          <Skeleton className="size-4 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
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
