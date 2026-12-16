import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTaskWrites } from "@/features/tasks/queries";
import { normalizeTag, TAG_PATTERN } from "@pi-canopy/shared/contract/keys";
import {
  TASK_PRIORITIES,
  type TaskEdit,
  type TaskPriority,
  type TaskRow,
} from "@pi-canopy/shared/contract/tasks/task";
import { ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PriorityDot } from "../card/priority-icon";
import { PRIORITY_LABELS } from "../tracker-list";
import { bulkFailureMessage, runBulk } from "./run-bulk";

interface SelectionBarProps {
  projectId: string;
  /** The selected seeds, in view order. */
  rows: readonly TaskRow[];
  /** Seeds in the current view, for Select all. */
  visibleCount: number;
  allTags: readonly string[];
  onSelectAll(): void;
  onClear(): void;
  /** Deselects the seeds whose call succeeded; failed ones stay selected (SP-22). */
  onDone(doneIds: readonly string[]): void;
}

/** Add tag: pick an existing tag or create the typed one. */
function AddTagPicker({
  allTags,
  disabled,
  onPick,
}: {
  allTags: readonly string[];
  disabled: boolean;
  onPick(tag: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const typed = normalizeTag(query);
  const canCreate = TAG_PATTERN.test(typed) && !allTags.includes(typed);
  const pick = (tag: string) => {
    setOpen(false);
    setQuery("");
    onPick(tag);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={disabled}>
          Add tag
          <ChevronDownIcon aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-0">
        <Command label="Add tag">
          <CommandInput placeholder="Find or create a tag" value={query} onValueChange={setQuery} />
          <CommandList>
            <CommandEmpty>{canCreate ? null : "No tags"}</CommandEmpty>
            <CommandGroup>
              {allTags.map((tag) => (
                <CommandItem key={tag} value={tag} onSelect={() => pick(tag)}>
                  <span className="truncate">#{tag}</span>
                </CommandItem>
              ))}
              {canCreate ? (
                <CommandItem value={`create ${typed}`} onSelect={() => pick(typed)}>
                  <PlusIcon aria-hidden />
                  <span className="truncate">Create #{typed}</span>
                </CommandItem>
              ) : null}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The bar that replaces the toolbar while seeds are selected (SP-21): "N selected", Select all,
 * Clear, and Set priority, Add tag, Remove tag and Close. Each action calls the per-seed endpoint
 * one seed at a time (SP-22).
 */
export function SelectionBar(props: SelectionBarProps) {
  const { projectId, rows, visibleCount, allTags } = props;
  const writes = useTaskWrites(projectId);
  const [busy, setBusy] = useState(false);
  const selectedTags = [...new Set(rows.flatMap((row) => row.tags))].toSorted();

  const run = async (verb: string, call: (row: TaskRow) => Promise<unknown> | null) => {
    setBusy(true);
    try {
      const outcome = await runBulk(rows, call);
      props.onDone(outcome.done);
      if (outcome.failed.length > 0) toast.error(bulkFailureMessage(verb, outcome.failed));
    } finally {
      setBusy(false);
    }
  };
  const patch = (row: TaskRow, edit: TaskEdit) =>
    writes.patch.mutateAsync({ taskId: row.id, edit });

  const setPriority = (priority: TaskPriority | null) =>
    void run("set the priority of", (row) =>
      (row.priority ?? null) === priority ? null : patch(row, { priority }),
    );
  const addTag = (tag: string) =>
    void run(`add #${tag} to`, (row) =>
      row.tags.includes(tag) ? null : patch(row, { tags: [...row.tags, tag] }),
    );
  const removeTag = (tag: string) =>
    void run(`remove #${tag} from`, (row) =>
      row.tags.includes(tag) ? patch(row, { tags: row.tags.filter((t) => t !== tag) }) : null,
    );
  const close = () =>
    void run("close", (row) =>
      row.closed === null ? writes.close.mutateAsync({ taskId: row.id, closed: "done" }) : null,
    );

  return (
    <div
      role="toolbar"
      aria-label="Selected seeds"
      aria-busy={busy || undefined}
      className="flex flex-wrap items-center gap-2"
    >
      <p className="text-sm font-medium tabular-nums" aria-live="polite">
        {rows.length} selected
      </p>
      {rows.length < visibleCount ? (
        <Button type="button" variant="ghost" size="sm" onClick={props.onSelectAll}>
          Select all
        </Button>
      ) : null}
      <Button type="button" variant="ghost" size="sm" onClick={props.onClear}>
        <XIcon aria-hidden />
        Clear
      </Button>
      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="sm" disabled={busy}>
              Set priority
              <ChevronDownIcon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {TASK_PRIORITIES.map((priority) => (
              <DropdownMenuItem key={priority} onSelect={() => setPriority(priority)}>
                <PriorityDot priority={priority} />
                {PRIORITY_LABELS[priority]}
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onSelect={() => setPriority(null)}>
              <PriorityDot priority={undefined} />
              No priority
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <AddTagPicker allTags={allTags} disabled={busy} onPick={addTag} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || selectedTags.length === 0}
            >
              Remove tag
              <ChevronDownIcon aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
            {selectedTags.map((tag) => (
              <DropdownMenuItem key={tag} onSelect={() => removeTag(tag)}>
                <span className="truncate">#{tag}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={close}>
          Close
        </Button>
      </div>
    </div>
  );
}
