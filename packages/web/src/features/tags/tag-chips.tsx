import { Badge } from "@/components/ui/badge";
import { cn } from "cn";
import { PlusIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

/** One user tag. With `onRemove` it carries a `×` button. */
export function TagChip({
  tag,
  onRemove,
  disabled = false,
}: {
  tag: string;
  onRemove?: () => void;
  disabled?: boolean;
}) {
  return (
    <Badge
      variant="secondary"
      className={cn("font-mono", onRemove !== undefined && "overflow-visible pr-0.5")}
    >
      {tag}
      {onRemove === undefined ? null : (
        <ChipButton label={`Remove tag ${tag}`} disabled={disabled} onClick={onRemove}>
          <XIcon />
        </ChipButton>
      )}
    </Badge>
  );
}

/**
 * An agent suggestion (FR-11a): a dashed chip split in two buttons by a dashed rule. `+ tag`
 * accepts it, `×` dismisses it. Without the handlers it only shows the tag (the phone header,
 * which opens the editor instead).
 */
export function SuggestionChip({
  tag,
  onAccept,
  onDismiss,
  disabled = false,
}: {
  tag: string;
  onAccept?: () => void;
  onDismiss?: () => void;
  disabled?: boolean;
}) {
  const interactive = onAccept !== undefined && onDismiss !== undefined;
  return (
    <Badge
      variant="outline"
      data-suggested=""
      className={cn(
        "border-dashed border-muted-foreground/50 font-mono text-muted-foreground",
        interactive && "gap-0 overflow-visible px-0.5",
      )}
    >
      {interactive ? (
        <>
          <ChipButton
            label={`Add suggested tag ${tag}`}
            disabled={disabled}
            onClick={onAccept}
            hit="start"
            className="gap-0.5 px-1 text-foreground"
          >
            <PlusIcon />
            {tag}
          </ChipButton>
          <ChipButton
            label={`Dismiss suggested tag ${tag}`}
            disabled={disabled}
            onClick={onDismiss}
            hit="end"
            className="ml-0.5 rounded-l-none border-l border-dashed border-muted-foreground/50 pl-0.5 pointer-coarse:min-w-[30px]"
          >
            <XIcon />
          </ChipButton>
        </>
      ) : (
        <>
          <PlusIcon aria-hidden />
          {tag}
        </>
      )}
    </Badge>
  );
}

/**
 * Where a chip button's touch area grows: every side, or every side but the one it shares with
 * the chip's other button, so the two never overlap. 14 px on a 16 px button makes 44 px.
 */
const HIT = {
  all: "pointer-coarse:after:-inset-3.5",
  start:
    "pointer-coarse:after:-inset-y-3.5 pointer-coarse:after:-left-3.5 pointer-coarse:after:right-0",
  end: "pointer-coarse:after:-inset-y-3.5 pointer-coarse:after:left-0 pointer-coarse:after:-right-3.5",
} as const;

/**
 * A button inside a chip. On coarse pointers an `after:` box stretches its hit area to 44 px,
 * so the chip stays 20 px tall. The chip must not clip it (`overflow-visible`).
 */
function ChipButton({
  label,
  disabled,
  onClick,
  hit = "all",
  className,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  hit?: keyof typeof HIT;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "relative inline-flex h-4 min-w-4 items-center justify-center rounded-full text-current outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 pointer-coarse:after:absolute [&>svg]:size-3",
        HIT[hit],
        className,
      )}
    >
      {children}
    </button>
  );
}
