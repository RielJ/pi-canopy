/**
 * A `select` card's options, each with its description. A single choice sends on click; a
 * multi-select card toggles its options and sends them with a button.
 */
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { CardOption, CardPrompt } from "@pi-canopy/shared/cards/cards";
import { useState } from "react";

const ROW =
  "h-auto min-h-9 w-full flex-col items-start justify-center gap-0.5 px-3 py-2 text-left font-normal whitespace-normal pointer-coarse:min-h-11";

type SelectPrompt = Extract<CardPrompt, { kind: "select" }>;

export function SelectOptions({
  prompt,
  busy,
  onSend,
}: {
  prompt: SelectPrompt;
  busy: boolean;
  onSend: (choices: string[]) => void;
}) {
  const [choices, setChoices] = useState<string[]>([]);
  if (!prompt.multiSelect) {
    return (
      <div role="group" aria-label={prompt.title} className="flex flex-col gap-1.5">
        {prompt.options.map((option) => (
          <Button
            key={option.label}
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => onSend([option.label])}
            className={ROW}
          >
            <OptionText option={option} />
          </Button>
        ))}
      </div>
    );
  }
  return (
    <>
      <OptionToggles prompt={prompt} disabled={busy} choices={choices} onChange={setChoices} />
      <Button
        type="button"
        size="sm"
        className="self-start"
        disabled={busy || choices.length === 0}
        onClick={() => onSend(choices)}
      >
        {choices.length > 1 ? `Send ${choices.length} choices` : "Send"}
      </Button>
    </>
  );
}

/** The options as toggles, for an answer sent later. A tap on a single choice only replaces it. */
export function OptionToggles({
  prompt,
  disabled,
  choices,
  onChange,
}: {
  prompt: SelectPrompt;
  disabled: boolean;
  choices: readonly string[];
  /** The labels picked, in the card's order. */
  onChange: (choices: string[]) => void;
}) {
  const shared = {
    orientation: "vertical" as const,
    spacing: 1.5,
    disabled,
    "aria-label": prompt.title,
    className: "w-full",
  };
  const items = prompt.options.map((option) => (
    <ToggleGroupItem
      key={option.label}
      value={option.label}
      variant="outline"
      className={`${ROW} data-[state=on]:border-primary data-[state=on]:bg-primary/10`}
    >
      <OptionText option={option} />
    </ToggleGroupItem>
  ));
  if (!prompt.multiSelect) {
    return (
      <ToggleGroup
        {...shared}
        type="single"
        value={choices[0] ?? ""}
        onValueChange={(label) => {
          if (label !== "") onChange([label]);
        }}
      >
        {items}
      </ToggleGroup>
    );
  }
  return (
    <>
      <p className="text-xs text-muted-foreground">Choose any that apply.</p>
      <ToggleGroup
        {...shared}
        type="multiple"
        value={[...choices]}
        onValueChange={(picked) =>
          onChange(prompt.options.flatMap(({ label }) => (picked.includes(label) ? [label] : [])))
        }
      >
        {items}
      </ToggleGroup>
    </>
  );
}

function OptionText({ option }: { option: CardOption }) {
  return (
    <>
      <span dir="auto" className="wrap-anywhere">
        {option.label}
      </span>
      {option.description === undefined ? null : (
        <span dir="auto" className="text-xs font-normal wrap-anywhere text-muted-foreground">
          {option.description}
        </span>
      )}
    </>
  );
}
