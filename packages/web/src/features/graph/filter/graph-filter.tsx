import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { SlidersHorizontalIcon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ToolbarTooltip } from "../toolbar/toolbar-tooltip";
import {
  activeFilterCount,
  MODE_LABEL,
  STATUS_GROUP_LABEL,
  STATUS_GROUPS,
  THREAD_MODES,
  type StatusGroup,
  type ThreadFilter,
} from "./filter";

const EMPTY: ThreadFilter = {};
const NO_TAGS: readonly string[] = [];

/** Keep only known values, in display order, so a toggle group's strings narrow without a cast. */
function pick<T extends string>(all: readonly T[], values: readonly string[]): T[] {
  return all.filter((value) => values.includes(value));
}

/**
 * The thread filter (W8): a title search, status-group, mode and tag toggles, "Hide settled",
 * and Clear. The button carries a count badge while any filter is set. Every change goes straight
 * to `onChange`; the route keeps the filter in the URL.
 */
export function GraphFilter({
  filter,
  tags = NO_TAGS,
  titleSearch = true,
  onChange,
}: {
  filter: ThreadFilter;
  /** Tags to offer (FR-11a), sorted. Selected tags stay listed even when no thread has them. */
  tags?: readonly string[];
  /**
   * Show the title search inside the popover. Off when the page has its own search bar: the badge
   * and Clear then leave the search alone.
   */
  titleSearch?: boolean;
  onChange(filter: ThreadFilter): void;
}) {
  const count = activeFilterCount(titleSearch ? filter : { ...filter, q: undefined });
  const label = count === 0 ? "Filter threads" : `Filter threads, ${count} active`;
  return (
    <Popover>
      <ToolbarTooltip label="Filter threads">
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon-lg"
            aria-label={label}
            className="relative size-10 shrink-0 bg-card"
          >
            <SlidersHorizontalIcon />
            {count === 0 ? null : (
              <span
                aria-hidden
                className="absolute -top-1.5 -right-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[0.7rem] font-semibold text-primary-foreground tabular-nums"
              >
                {count}
              </span>
            )}
          </Button>
        </PopoverTrigger>
      </ToolbarTooltip>
      <PopoverContent
        align="end"
        collisionPadding={12}
        className="flex max-h-(--radix-popover-content-available-height) w-[min(22rem,calc(100vw-1.5rem))] flex-col gap-4 overflow-y-auto"
      >
        <FilterForm
          filter={filter}
          tags={tags}
          titleSearch={titleSearch}
          count={count}
          onChange={onChange}
        />
      </PopoverContent>
    </Popover>
  );
}

function FilterForm({
  filter,
  tags,
  titleSearch,
  count,
  onChange,
}: {
  filter: ThreadFilter;
  tags: readonly string[];
  titleSearch: boolean;
  /** Active controls this form can clear. */
  count: number;
  onChange(filter: ThreadFilter): void;
}) {
  const ids = useId();
  // Local text, so typing never waits on the router; the URL follows each keystroke.
  const [query, setQuery] = useState(filter.q ?? "");
  const status = filter.status ?? [];
  const mode = filter.mode ?? [];
  const tag = filter.tag ?? [];
  const tagOptions = [...new Set([...tags, ...tag])];
  const change = (patch: ThreadFilter) => onChange({ ...filter, ...patch });

  return (
    <>
      {titleSearch ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${ids}-q`}>Search titles</Label>
          <Input
            id={`${ids}-q`}
            type="search"
            value={query}
            placeholder="Words in the title"
            autoComplete="off"
            onChange={(event) => {
              setQuery(event.target.value);
              change({ q: event.target.value });
            }}
          />
        </div>
      ) : null}
      <FilterGroup
        label="Status"
        values={status}
        options={STATUS_GROUPS.map((group) => ({ value: group, label: STATUS_GROUP_LABEL[group] }))}
        onChange={(values) => change({ status: pick<StatusGroup>(STATUS_GROUPS, values) })}
      />
      <FilterGroup
        label="Mode"
        values={mode}
        options={THREAD_MODES.map((value) => ({ value, label: MODE_LABEL[value] }))}
        onChange={(values) => change({ mode: pick<ThreadMode>(THREAD_MODES, values) })}
      />
      {tagOptions.length === 0 ? null : (
        <FilterGroup
          label="Tags"
          values={tag}
          options={tagOptions.map((value) => ({ value, label: value }))}
          onChange={(values) => change({ tag: pick(tagOptions, values) })}
        />
      )}
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`${ids}-settled`} className="flex-col items-start gap-0.5">
          Hide settled
          <span className="text-xs font-normal text-muted-foreground">
            Done, dropped and archived threads
          </span>
        </Label>
        <Switch
          id={`${ids}-settled`}
          checked={filter.hideSettled === true}
          onCheckedChange={(checked) => change({ hideSettled: checked })}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`${ids}-merged`} className="flex-col items-start gap-0.5">
          Show merged features
          <span className="text-xs font-normal text-muted-foreground">
            Feature trees already merged into base
          </span>
        </Label>
        <Switch
          id={`${ids}-merged`}
          checked={filter.showMerged === true}
          onCheckedChange={(checked) => change({ showMerged: checked })}
        />
      </div>
      <Button
        type="button"
        variant="outline"
        disabled={count === 0}
        onClick={() => {
          setQuery("");
          onChange(titleSearch || filter.q === undefined ? EMPTY : { q: filter.q });
        }}
      >
        Clear
      </Button>
    </>
  );
}

function FilterGroup({
  label,
  values,
  options,
  onChange,
}: {
  label: string;
  values: readonly string[];
  options: readonly { value: string; label: string }[];
  onChange(values: string[]): void;
}) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-sm font-medium">
        {label}
      </span>
      <ToggleGroup
        type="multiple"
        variant="outline"
        size="sm"
        spacing={1}
        aria-labelledby={labelId}
        value={[...values]}
        onValueChange={onChange}
        className="w-full flex-wrap"
      >
        {options.map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value}
            className="h-8 data-[state=on]:border-primary/60 data-[state=on]:bg-primary/15 data-[state=on]:text-foreground"
          >
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
