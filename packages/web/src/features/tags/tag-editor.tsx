import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useRequestId } from "@/lib/use-request-id";
import { MAX_TAGS_PER_THREAD } from "@pi-canopy/shared/keys";
import { cn } from "cn";
import { useId, useState, type KeyboardEvent } from "react";
import { useTagEdit, type TagEdit } from "./queries";
import { SuggestionChip, TagChip } from "./tag-chips";
import { addTag, FULL_MESSAGE, tagCompletions } from "./tag-input";

/**
 * The FR-11a tag editor: the thread's tags as removable chips, an input that autocompletes from
 * `existing` (every tag in the graph store), and the agent's suggestions as dashed chips. Typed
 * text is normalised with the shared `normalizeTag`; an invalid tag shows an inline error, and
 * the input is disabled at {@link MAX_TAGS_PER_THREAD} tags.
 */
export function TagEditor({
  threadId,
  tags,
  suggestedTags,
  existing,
  autoFocus = false,
}: {
  threadId: string;
  tags: readonly string[];
  suggestedTags: readonly string[];
  existing: readonly string[];
  /** Focus the input on mount. Off on phones: the keyboard would cover the suggestions. */
  autoFocus?: boolean;
}) {
  const edit = useTagEdit(threadId);
  const requestId = useRequestId();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const [listOpen, setListOpen] = useState(false);
  const inputId = useId();
  const listId = useId();
  const hintId = useId();
  // While a tag list saves, show it as sent.
  const pendingSet =
    edit.isPending && edit.variables.edit.kind === "set" ? edit.variables.edit : null;
  const current = pendingSet?.tags ?? tags;
  const full = current.length >= MAX_TAGS_PER_THREAD;
  const options = listOpen ? tagCompletions({ query, existing, current }) : [];
  const activeOption = options[active];

  const submit = (next: TagEdit) => {
    edit.mutate({ edit: next, requestId: requestId({ threadId, ...next }) });
  };
  const add = (input: string) => {
    if (edit.isPending) return;
    const result = addTag(current, input);
    switch (result.kind) {
      case "empty":
        return;
      case "duplicate":
        setQuery("");
        setError(null);
        return;
      case "invalid":
      case "full":
        setError(result.message);
        return;
      case "added":
        setQuery("");
        setError(null);
        setActive(-1);
        submit({ kind: "set", tags: result.tags });
    }
  };
  const remove = (tag: string) => submit({ kind: "set", tags: current.filter((t) => t !== tag) });

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        setListOpen(true);
        const step = event.key === "ArrowDown" ? 1 : -1;
        const count = tagCompletions({ query, existing, current }).length;
        // Cycle through -1 (the typed text), then each option.
        if (count > 0) setActive((i) => ((i + 1 + step + count + 1) % (count + 1)) - 1);
        return;
      }
      case "Enter":
      case ",":
        event.preventDefault();
        add(activeOption ?? query);
        return;
      case "Escape":
        if (listOpen && options.length > 0) {
          // Close the list, not the panel.
          event.preventDefault();
          event.stopPropagation();
          setListOpen(false);
          setActive(-1);
        }
        return;
      case "Backspace":
        if (query === "" && current.length > 0 && !edit.isPending) {
          const last = current.at(-1);
          if (last !== undefined) remove(last);
        }
        return;
    }
  };

  return (
    <FieldGroup className="gap-5">
      <Field
        data-invalid={error !== null ? true : undefined}
        data-disabled={full ? true : undefined}
      >
        {/* The panel's title already reads "Tags"; the label only names the input. */}
        <FieldLabel htmlFor={inputId} className="sr-only">
          Tags
        </FieldLabel>
        {current.length === 0 ? null : (
          <ul aria-label="Tags" className="flex flex-wrap gap-2">
            {current.map((tag) => (
              <li key={tag}>
                <TagChip tag={tag} disabled={edit.isPending} onRemove={() => remove(tag)} />
              </li>
            ))}
          </ul>
        )}
        <div className="relative">
          <Input
            id={inputId}
            role="combobox"
            aria-expanded={options.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeOption === undefined ? undefined : `${listId}-${active}`}
            aria-describedby={hintId}
            aria-invalid={error !== null ? true : undefined}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="done"
            // eslint-disable-next-line jsx-a11y/no-autofocus -- the user opened the editor to type.
            autoFocus={autoFocus}
            placeholder={full ? "Remove a tag to add another" : "Add a tag"}
            disabled={full}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setError(null);
              setActive(-1);
              setListOpen(true);
            }}
            // The list opens on typing or an arrow key, not on focus, so it doesn't cover the
            // panel the moment it opens.
            onBlur={() => setListOpen(false)}
            onKeyDown={onKeyDown}
          />
          <ul
            id={listId}
            // The ARIA combobox pattern: the input owns the keyboard through aria-activedescendant.
            // eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role
            role="listbox"
            aria-label="Existing tags"
            hidden={options.length === 0}
            className="absolute inset-x-0 top-full z-10 mt-1 flex flex-col overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
          >
            {options.map((tag, index) => (
              <li
                key={tag}
                id={`${listId}-${index}`}
                // eslint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- ARIA option of the listbox above.
                role="option"
                aria-selected={index === active}
                // Keep focus in the input: pick on mousedown, before the blur closes the list.
                onMouseDown={(event) => {
                  event.preventDefault();
                  add(tag);
                }}
                className={cn(
                  "flex min-h-8 cursor-default items-center rounded-sm px-2 font-mono text-sm pointer-coarse:min-h-11",
                  index === active && "bg-accent text-accent-foreground",
                )}
              >
                {tag}
              </li>
            ))}
          </ul>
        </div>
        {error === null ? (
          <FieldDescription id={hintId}>
            {full
              ? FULL_MESSAGE
              : `${current.length} of ${MAX_TAGS_PER_THREAD}. Lowercase letters, digits and "-"; spaces become "-".`}
          </FieldDescription>
        ) : (
          <FieldError id={hintId}>{error}</FieldError>
        )}
      </Field>
      {suggestedTags.length === 0 ? null : (
        <Field>
          <FieldLabel asChild>
            <h3>Suggested</h3>
          </FieldLabel>
          <ul aria-label="Suggested tags" className="flex flex-wrap gap-2">
            {suggestedTags.map((tag) => (
              <li key={tag}>
                <SuggestionChip
                  tag={tag}
                  disabled={edit.isPending}
                  onAccept={() => submit({ kind: "accept", tag })}
                  onDismiss={() => submit({ kind: "dismiss", tag })}
                />
              </li>
            ))}
          </ul>
        </Field>
      )}
    </FieldGroup>
  );
}
