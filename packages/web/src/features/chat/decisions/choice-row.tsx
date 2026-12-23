import { type ReactNode, useId } from "react";
import { RadioGroupItem } from "@/components/ui/radio-group";

/** One choice of a radio group on a card. `children` sit under it, outside its label. */
export function ChoiceRow({
  value,
  label,
  description,
  badge,
  disabled = false,
  children,
}: {
  value: string;
  label: string;
  description: string;
  badge?: ReactNode;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col rounded-lg border has-data-checked:border-primary has-data-checked:bg-primary/10">
      <label className="flex min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 has-disabled:cursor-default">
        <RadioGroupItem value={value} disabled={disabled} aria-describedby={id} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium">{label}</span>
          <span id={id} className="text-xs wrap-anywhere text-muted-foreground">
            {description}
          </span>
        </span>
        {badge}
      </label>
      {children}
    </div>
  );
}
