import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export function ActionButton({
  label,
  busy,
  disabled,
  variant = "default",
  onClick,
}: {
  label: string;
  busy: boolean;
  disabled: boolean;
  variant?: "default" | "outline";
  onClick(): void;
}) {
  return (
    <Button
      type="button"
      variant={variant}
      disabled={disabled}
      aria-busy={busy || undefined}
      className="pointer-coarse:h-10"
      onClick={onClick}
    >
      {busy ? <Spinner data-icon="inline-start" /> : null}
      {label}
    </Button>
  );
}
