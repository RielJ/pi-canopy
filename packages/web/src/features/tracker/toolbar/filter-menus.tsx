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
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { ArrowDownUpIcon, CheckIcon, ChevronDownIcon } from "lucide-react";

/** The trigger every toolbar dropdown shares: label, how many are picked, a chevron. */
function TriggerButton({
  label,
  picked,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { label: string; picked: number }) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={picked === 0 ? label : `${label}, ${picked} selected`}
      className={cn("tabular-nums", picked > 0 && "border-foreground/30", className)}
      {...props}
    >
      {label}
      {picked === 0 ? null : <span className="text-muted-foreground">{picked}</span>}
      <ChevronDownIcon aria-hidden className="text-muted-foreground" />
    </Button>
  );
}

export interface MultiOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly count: number;
}

/** A multi-select dropdown (SP-2): options OR together, each with its count under other filters. */
export function MultiSelectMenu<T extends string>({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: readonly MultiOption<T>[];
  selected: readonly T[];
  onChange(next: T[]): void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <TriggerButton label={label} picked={selected.length} />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label} className="min-w-44">
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.value}
            checked={selected.includes(option.value)}
            // Keep the menu open, so several options can be picked in one go.
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) =>
              onChange(
                checked
                  ? [...selected, option.value]
                  : selected.filter((value) => value !== option.value),
              )
            }
          >
            <span className="flex-1">{option.label}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{option.count}</span>
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A single-choice dropdown: Filed by (SP-2) and Sort (SP-4). */
export function SingleSelectMenu<T extends string>({
  label,
  options,
  value,
  defaultValue,
  onChange,
  sort = false,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  defaultValue: T;
  onChange(next: T): void;
  sort?: boolean;
}) {
  const current = options.find((option) => option.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {sort ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Sort: ${current?.label ?? ""}`}
          >
            <ArrowDownUpIcon aria-hidden className="text-muted-foreground" />
            {current?.label}
          </Button>
        ) : (
          <TriggerButton label={label} picked={value === defaultValue ? 0 : 1} />
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label} align={sort ? "end" : "start"} className="min-w-44">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const option = options.find((o) => o.value === next);
            if (option !== undefined) onChange(option.value);
          }}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Tags (SP-2): a searchable list of every tag in view, with counts. Selected tags AND together. */
export function TagsMenu({
  tags,
  selected,
  onChange,
}: {
  tags: readonly { tag: string; count: number }[];
  selected: readonly string[];
  onChange(next: string[]): void;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <TriggerButton label="Tags" picked={selected.length} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-0">
        <Command label="Tags">
          <CommandInput placeholder="Filter tags" />
          <CommandList>
            <CommandEmpty>No tags</CommandEmpty>
            <CommandGroup>
              {tags.map(({ tag, count }) => {
                const checked = selected.includes(tag);
                return (
                  <CommandItem
                    key={tag}
                    value={tag}
                    aria-checked={checked}
                    onSelect={() =>
                      onChange(checked ? selected.filter((t) => t !== tag) : [...selected, tag])
                    }
                  >
                    <CheckIcon aria-hidden className={checked ? "opacity-100" : "opacity-0"} />
                    <span className="flex-1 truncate">#{tag}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
