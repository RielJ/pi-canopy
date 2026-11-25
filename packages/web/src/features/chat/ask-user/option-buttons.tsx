import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { AskUserQuestion as Question } from "@pi-canopy/shared/threads/ask-user";

/** One toggle per option: single-select replaces the choice, multi-select toggles each. */
export function OptionButtons({
  question,
  value,
  disabled,
  onChange,
}: {
  question: Question;
  value: readonly string[];
  disabled: boolean;
  onChange: (labels: string[]) => void;
}) {
  const items = question.options.map((option) => (
    <ToggleGroupItem
      key={option.label}
      value={option.label}
      variant="outline"
      className="h-auto min-h-9 w-full flex-col items-start justify-center gap-0.5 px-3 py-2 text-left whitespace-normal select-none pointer-coarse:min-h-11 data-[state=on]:border-primary data-[state=on]:bg-primary/10"
    >
      <span dir="auto" className="wrap-anywhere">
        {option.label}
      </span>
      {option.description === "" ? null : (
        <span dir="auto" className="text-xs font-normal wrap-anywhere text-muted-foreground">
          {option.description}
        </span>
      )}
    </ToggleGroupItem>
  ));
  const shared = {
    orientation: "vertical" as const,
    spacing: 1.5,
    disabled,
    "aria-label": question.question,
    className: "w-full",
  };
  return question.multiSelect ? (
    <ToggleGroup {...shared} type="multiple" value={[...value]} onValueChange={onChange}>
      {items}
    </ToggleGroup>
  ) : (
    <ToggleGroup
      {...shared}
      type="single"
      value={value[0] ?? ""}
      // A tap on the chosen option keeps it: single-select only replaces.
      onValueChange={(label) => {
        if (label !== "") onChange([label]);
      }}
    >
      {items}
    </ToggleGroup>
  );
}
