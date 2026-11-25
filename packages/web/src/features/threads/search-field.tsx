import { SearchIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { cn } from "@/lib/utils";

/** Blank text means no search, so the URL drops the param. */
const normalize = (text: string): string | undefined => (text.trim() === "" ? undefined : text);

/**
 * A search box whose value lives in the URL (`?q=`). The text is local, so typing never waits on
 * the router; each keystroke still goes to `onChange`. When the URL changes from elsewhere (a
 * "Clear filter" button, the back button), the box follows it.
 *
 * Escape clears a non-empty box; the × button does the same.
 */
export function SearchField({
  value,
  onChange,
  label,
  placeholder,
  className,
}: {
  /** The search in the URL; undefined when there is none. */
  value: string | undefined;
  onChange(value: string | undefined): void;
  /** The accessible name, e.g. "Search threads". */
  label: string;
  placeholder: string;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value ?? "");
  // Follow the URL when it changes from outside this box (adjusting state during render).
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (normalize(text) !== value) setText(value ?? "");
  }

  const change = (next: string) => {
    setText(next);
    onChange(normalize(next));
  };

  return (
    <InputGroup className={cn("h-10 bg-card", className)}>
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        enterKeyHint="search"
        spellCheck={false}
        value={text}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || text === "") return;
          event.preventDefault();
          event.stopPropagation();
          change("");
        }}
        // The browser's own × would sit next to ours.
        className="[&::-webkit-search-cancel-button]:appearance-none"
      />
      {text === "" ? null : (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-sm"
            aria-label="Clear search"
            className="text-muted-foreground"
            onClick={() => {
              change("");
              inputRef.current?.focus();
            }}
          >
            <XIcon />
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
