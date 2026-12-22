import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { ChevronDownIcon, GitBranchIcon } from "lucide-react";
import { useState } from "react";
import { useBranches } from "./queries";

/** Touch targets: list rows grow to 40 px on a coarse pointer. */
const ITEM_CLASS = "pointer-coarse:min-h-10";

/**
 * The new thread's base branch: a combobox over the repo's branches. `value` is the user's pick;
 * null means the checked-out branch, which the chip shows until the user picks another. The
 * name hides on a narrow composer (an `@container` ancestor), like the model picker's.
 */
export function BranchPicker({
  projectId,
  value,
  onChange,
}: {
  projectId: string;
  value: string | null;
  onChange: (branch: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const branches = useBranches(projectId);
  const current = branches.data?.current ?? null;
  const shown = value ?? current;
  const name = shown ?? "Current branch";

  const pick = (branch: string) => {
    // Picking the checked-out branch is the same as not picking: the server's default.
    onChange(branch === current ? null : branch);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          // PopoverTrigger adds aria-controls (the popover's id), which this static check can't see.
          // eslint-disable-next-line jsx-a11y/role-has-required-aria-props
          role="combobox"
          aria-expanded={open}
          aria-label={`Base branch: ${name}. Change base branch`}
          title="The branch the new chat starts from"
          className="h-9 max-w-48 min-w-0 shrink-0 gap-1 px-1.5 font-mono text-sm font-medium text-muted-foreground pointer-coarse:h-10"
        >
          <GitBranchIcon aria-hidden />
          {/* `not-sr-only` resets white-space, so the name truncates on an inner span. */}
          <span className="sr-only min-w-0 @sm:not-sr-only">
            <span className="block truncate">{name}</span>
          </span>
          <ChevronDownIcon aria-hidden className="hidden opacity-60 @sm:block" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        className="w-[min(18rem,calc(100vw-1rem))] p-0"
      >
        <Command label="Base branch">
          <CommandInput placeholder="Search branches…" />
          <CommandList>
            {branches.isPending ? (
              <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
                <Spinner aria-hidden />
                Loading branches…
              </div>
            ) : branches.isError ? (
              <div className="flex flex-col items-start gap-2 px-2 py-3 text-sm">
                <p className="text-muted-foreground">Couldn't load the branches.</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void branches.refetch()}
                >
                  Retry
                </Button>
              </div>
            ) : (
              <>
                <CommandEmpty>No branch matches.</CommandEmpty>
                <CommandGroup>
                  {branches.data.branches.map((branch) => (
                    <CommandItem
                      key={branch}
                      value={branch}
                      data-checked={branch === shown ? "true" : undefined}
                      className={cn("font-mono", ITEM_CLASS)}
                      onSelect={pick}
                    >
                      <span className="truncate">{branch}</span>
                      {branch === current ? (
                        <span className="shrink-0 font-sans text-xs text-muted-foreground">
                          current
                        </span>
                      ) : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
