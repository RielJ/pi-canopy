import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CheckIcon, CopyIcon, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";

/** How long the button says "Copied" before it reads as a copy button again. */
export const COPIED_RESET_MS = 2000;

/**
 * Copies `getText()` (or runs `copy`) to the clipboard and says "Copied" with a check for 2 s, also
 * announced to screen readers. `label` names the action ("Copy path"); `showLabel` prints it next
 * to the icon, otherwise it is the accessible name only. `icon` replaces the copy icon, so two
 * buttons side by side that copy different things look different.
 */
export function CopyButton({
  label,
  copy,
  showLabel = false,
  className,
  size = showLabel ? "xs" : "icon-xs",
  variant = "ghost",
  icon = CopyIcon,
}: {
  label: string;
  copy: () => Promise<void>;
  showLabel?: boolean;
  className?: string;
  size?: ComponentProps<typeof Button>["size"];
  variant?: ComponentProps<typeof Button>["variant"];
  icon?: LucideIcon;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function onClick() {
    try {
      await copy();
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
  }

  const Icon = copied ? CheckIcon : icon;
  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size}
        aria-label={showLabel ? undefined : label}
        title={label}
        className={cn("text-muted-foreground hover:text-foreground", className)}
        onClick={() => void onClick()}
        data-copied={copied ? "true" : undefined}
      >
        <Icon aria-hidden />
        {showLabel && <span>{copied ? "Copied" : label}</span>}
      </Button>
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied" : ""}
      </span>
    </>
  );
}

/** `navigator.clipboard.writeText`, as a `copy` for `CopyButton`. */
export function copyText(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}
