import { Badge } from "@/components/ui/badge";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { HarnessRow } from "@/features/settings/harness-row";
import type { HarnessId } from "@pi-canopy/shared/harness";
import { useId } from "react";

/** The server's harnesses as one choice. One that cannot run shows how to fix it instead. */
export function HarnessPicker({
  rows,
  value,
  onPick,
}: {
  rows: readonly HarnessRow[];
  value: HarnessId | undefined;
  onPick: (harness: HarnessId) => void;
}) {
  const id = useId();
  return (
    <RadioGroup
      aria-label="Default harness"
      value={value ?? ""}
      onValueChange={(next) => {
        const row = rows.find((one) => one.name === next);
        if (row !== undefined) onPick(row.name);
      }}
      className="gap-0 divide-y rounded-lg border"
    >
      {rows.map((row) => (
        <label
          key={row.name}
          htmlFor={`${id}-${row.name}`}
          className="flex min-w-0 items-start gap-3 px-3 py-3 text-sm has-disabled:cursor-not-allowed"
        >
          <RadioGroupItem
            id={`${id}-${row.name}`}
            value={row.name}
            disabled={!row.usable}
            className="mt-0.5"
          />
          <span className="flex min-w-0 flex-col gap-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{row.name}</span>
              <Badge variant={row.tone}>{row.label}</Badge>
            </span>
            <span className="text-pretty wrap-anywhere text-muted-foreground">{row.summary}</span>
            {row.fixHint === undefined ? null : (
              <span className="text-pretty wrap-anywhere">{row.fixHint}</span>
            )}
          </span>
        </label>
      ))}
    </RadioGroup>
  );
}
