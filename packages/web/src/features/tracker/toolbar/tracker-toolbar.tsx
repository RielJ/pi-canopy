import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { KIND_LABELS } from "@/features/tasks/task-kind";
import { ListFilterIcon, XIcon } from "lucide-react";
import {
  clearTrackerFilters,
  type FacetCounts,
  FILED_FILTERS,
  FILED_LABELS,
  KIND_ORDER,
  OPEN_STATES,
  PRIORITY_FILTER_LABELS,
  PRIORITY_FILTERS,
  SORT_LABELS,
  STATE_LABELS,
  type TrackerFilter,
  type TrackerSearch,
  type TrackerStatus,
  TRACKER_SORTS,
  trackerTokens,
} from "../tracker-list";
import { MultiSelectMenu, SingleSelectMenu, TagsMenu } from "./filter-menus";

interface ToolbarProps {
  search: TrackerSearch;
  filter: TrackerFilter;
  counts: Record<TrackerStatus, number>;
  facets: FacetCounts;
  onSearch(next: TrackerSearch): void;
}

const SORT_OPTIONS = TRACKER_SORTS.map((value) => ({ value, label: SORT_LABELS[value] }));
const FILED_OPTIONS = FILED_FILTERS.map((value) => ({ value, label: FILED_LABELS[value] }));

/** The dropdowns and Sort. Inline from 640 px, inside the Filters sheet below it (SP-9). */
function FilterControls({ search, filter, facets, onSearch }: Omit<ToolbarProps, "counts">) {
  return (
    <>
      {filter.status === "open" ? (
        <MultiSelectMenu
          label="State"
          options={OPEN_STATES.map((value) => ({
            value,
            label: STATE_LABELS[value],
            count: facets.states[value],
          }))}
          selected={filter.states}
          onChange={(state) => onSearch({ ...search, state })}
        />
      ) : null}
      <MultiSelectMenu
        label="Kind"
        options={KIND_ORDER.map((value) => ({
          value,
          label: KIND_LABELS[value],
          count: facets.kinds[value],
        }))}
        selected={filter.kinds}
        onChange={(kind) => onSearch({ ...search, kind })}
      />
      <MultiSelectMenu
        label="Priority"
        options={PRIORITY_FILTERS.map((value) => ({
          value,
          label: PRIORITY_FILTER_LABELS[value],
          count: facets.priorities[value],
        }))}
        selected={filter.priorities}
        onChange={(priority) => onSearch({ ...search, priority })}
      />
      <TagsMenu
        tags={facets.tags}
        selected={filter.tags}
        onChange={(tag) => onSearch({ ...search, tag })}
      />
      <SingleSelectMenu
        label="Filed by"
        options={FILED_OPTIONS}
        value={filter.filed}
        defaultValue="anyone"
        onChange={(filed) => onSearch({ ...search, filed: filed === "anyone" ? undefined : filed })}
      />
    </>
  );
}

function SortMenu({ search, onSearch }: Pick<ToolbarProps, "search" | "onSearch">) {
  return (
    <SingleSelectMenu
      label="Sort"
      sort
      options={SORT_OPTIONS}
      value={search.sort ?? "newest"}
      defaultValue="newest"
      onChange={(sort) => onSearch({ ...search, sort: sort === "newest" ? undefined : sort })}
    />
  );
}

/**
 * The Seeds toolbar (SP-1 … SP-9): Open/Closed with counts, the filter dropdowns, Sort, and the
 * removable tokens. Below 640 px the dropdowns and Sort fold into one Filters sheet.
 */
export function TrackerToolbar(props: ToolbarProps) {
  const { search, filter, counts, onSearch } = props;
  const tokens = trackerTokens(search);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={1}
          aria-label="Status"
          value={filter.status}
          onValueChange={(value) => {
            if (value === "open") onSearch({ ...search, status: undefined });
            if (value === "closed") onSearch({ ...search, status: "closed", state: undefined });
          }}
        >
          <ToggleGroupItem value="open" className="tabular-nums">
            Open <span className="text-muted-foreground">{counts.open}</span>
          </ToggleGroupItem>
          <ToggleGroupItem value="closed" className="tabular-nums">
            Closed <span className="text-muted-foreground">{counts.closed}</span>
          </ToggleGroupItem>
        </ToggleGroup>
        <div className="flex flex-wrap items-center gap-2 max-sm:hidden">
          <FilterControls {...props} />
        </div>
        <div className="ml-auto max-sm:hidden">
          <SortMenu search={search} onSearch={onSearch} />
        </div>
        <Sheet>
          <SheetTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="ml-auto sm:hidden">
              <ListFilterIcon aria-hidden />
              Filters
              {tokens.length === 0 ? null : (
                <span className="text-muted-foreground tabular-nums">{tokens.length}</span>
              )}
            </Button>
          </SheetTrigger>
          <SheetContent side="bottom" className="max-h-[85dvh]">
            <SheetHeader>
              <SheetTitle>Filters</SheetTitle>
              <SheetDescription className="sr-only">Filter and sort the seeds.</SheetDescription>
            </SheetHeader>
            <div className="flex flex-wrap gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <FilterControls {...props} />
              <SortMenu search={search} onSearch={onSearch} />
            </div>
          </SheetContent>
        </Sheet>
      </div>
      {tokens.length === 0 ? null : (
        <ul aria-label="Active filters" className="flex flex-wrap items-center gap-1.5">
          {tokens.map((token) => (
            <li key={token.id}>
              <Button
                type="button"
                variant="secondary"
                size="xs"
                aria-label={`Remove ${token.label}`}
                className="max-w-64"
                onClick={() => onSearch(token.search)}
              >
                <span className="truncate">{token.label}</span>
                <XIcon aria-hidden />
              </Button>
            </li>
          ))}
          <li>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onSearch(clearTrackerFilters(search))}
            >
              Clear filters
            </Button>
          </li>
        </ul>
      )}
    </div>
  );
}
