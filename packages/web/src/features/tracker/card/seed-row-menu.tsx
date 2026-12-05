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
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTaskWrites } from "@/features/tasks/queries";
import { errorMessage } from "@/lib/api/errors";
import { MAX_TAGS_PER_THREAD, normalizeTag, TAG_PATTERN } from "@pi-canopy/shared/threads/tags";
import { TASK_PRIORITIES, type TaskRow } from "@pi-canopy/shared/tasks/task";
import { CheckIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { StartTaskDialog } from "../compose/start-task-dialog";
import { PRIORITY_LABELS } from "../tracker-list";
import { PriorityGlyph } from "./priority-icon";

const NO_PRIORITY = "none";

function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag) => b.includes(tag));
}

/**
 * Tags in the ⋯ menu (SP-20): a searchable multi-select of existing tags plus "Create #<typed>".
 * Changes stay in `draft`; the menu saves them as one PATCH when it closes.
 */
function TagPicker({
  allTags,
  draft,
  onChange,
}: {
  allTags: readonly string[];
  draft: readonly string[];
  onChange(next: string[]): void;
}) {
  const [query, setQuery] = useState("");
  const typed = normalizeTag(query);
  const canCreate = TAG_PATTERN.test(typed) && !allTags.includes(typed) && !draft.includes(typed);
  const full = draft.length >= MAX_TAGS_PER_THREAD;
  const options = [...new Set([...draft, ...allTags])];
  const toggle = (tag: string) =>
    onChange(draft.includes(tag) ? draft.filter((t) => t !== tag) : [...draft, tag]);
  return (
    // Keys stay in the search box rather than driving the menu's typeahead.
    <Command label="Tags" onKeyDown={(event) => event.stopPropagation()}>
      <CommandInput placeholder="Find or create a tag" value={query} onValueChange={setQuery} />
      <CommandList>
        <CommandEmpty>{canCreate ? null : "No tags"}</CommandEmpty>
        <CommandGroup>
          {options.map((tag) => {
            const checked = draft.includes(tag);
            return (
              <CommandItem
                key={tag}
                value={tag}
                aria-checked={checked}
                disabled={!checked && full}
                onSelect={() => toggle(tag)}
              >
                <CheckIcon aria-hidden className={checked ? "opacity-100" : "opacity-0"} />
                <span className="truncate">#{tag}</span>
              </CommandItem>
            );
          })}
          {canCreate ? (
            <CommandItem
              value={`create ${typed}`}
              disabled={full}
              onSelect={() => {
                onChange([...draft, typed]);
                setQuery("");
              }}
            >
              <PlusIcon aria-hidden />
              <span className="truncate">Create #{typed}</span>
            </CommandItem>
          ) : null}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

/**
 * The card's ⋯ menu (SP-20): Priority, Tags, Start (Ready seeds only), and Close as done or
 * Reopen. A failed write shows the server's error in a toast; the live topic keeps the card true.
 */
export function SeedRowMenu({
  projectId,
  row,
  allTags,
}: {
  projectId: string;
  row: TaskRow;
  allTags: readonly string[];
}) {
  const writes = useTaskWrites(projectId);
  const [draft, setDraft] = useState<readonly string[] | null>(null);
  const [starting, setStarting] = useState(false);
  const fail = (what: string) => (error: unknown) =>
    toast.error(`Couldn't ${what} ${row.title}`, { description: errorMessage(error) });

  const onOpenChange = (open: boolean) => {
    if (open) return setDraft(row.tags);
    if (draft !== null && !sameTags(draft, row.tags))
      writes.patch.mutate(
        { taskId: row.id, edit: { tags: [...draft] } },
        { onError: fail("save tags on") },
      );
    setDraft(null);
  };

  return (
    <>
      <DropdownMenu onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Actions for ${row.title}`}
            className="text-muted-foreground opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100"
          >
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Priority</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={row.priority ?? NO_PRIORITY}
                onValueChange={(value) => {
                  const priority = TASK_PRIORITIES.find((p) => p === value) ?? null;
                  if (priority === (row.priority ?? null)) return;
                  writes.patch.mutate(
                    { taskId: row.id, edit: { priority } },
                    { onError: fail("set the priority of") },
                  );
                }}
              >
                {TASK_PRIORITIES.map((priority) => (
                  <DropdownMenuRadioItem key={priority} value={priority}>
                    <PriorityGlyph priority={priority} />
                    {PRIORITY_LABELS[priority]}
                  </DropdownMenuRadioItem>
                ))}
                <DropdownMenuRadioItem value={NO_PRIORITY}>
                  <PriorityGlyph priority={undefined} />
                  No priority
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Tags</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-60 p-0">
              <TagPicker allTags={allTags} draft={draft ?? row.tags} onChange={setDraft} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          {row.state === "ready" ? (
            <DropdownMenuItem onSelect={() => setStarting(true)}>Start</DropdownMenuItem>
          ) : null}
          {row.closed === null ? (
            <DropdownMenuItem
              onSelect={() =>
                writes.close.mutate({ taskId: row.id, closed: "done" }, { onError: fail("close") })
              }
            >
              Close as done
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              onSelect={() => writes.reopen.mutate(row.id, { onError: fail("reopen") })}
            >
              Reopen
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <StartTaskDialog task={row} open={starting} onOpenChange={setStarting} />
    </>
  );
}
