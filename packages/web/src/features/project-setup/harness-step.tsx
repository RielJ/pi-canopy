import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { harnessRow } from "@/features/settings/harness-row";
import { useHarnesses } from "@/features/settings/queries";
import { SettingsSection } from "@/features/settings/settings-section";
import { TabStatus } from "@/features/settings/settings-form-status";
import type { ProjectSetupView } from "@pi-canopy/shared/project-setup/project-setup";
import { useEffect, useId, useRef, useState } from "react";
import type { SetupChange } from "./queries";

/**
 * The project's default harness (PS-1b). One that cannot run shows how to fix it instead of being
 * a choice. A server with a single working harness does not ask: the step saves it and moves on.
 */
export function HarnessStep({
  view,
  formId,
  onSave,
}: {
  view: ProjectSetupView;
  formId: string;
  onSave: (change: SetupChange) => void;
}) {
  const id = useId();
  const harnesses = useHarnesses();
  const rows = harnesses.data?.harnesses.map(harnessRow);
  const usable = rows?.filter((row) => row.usable) ?? [];
  const [choice, setChoice] = useState(view.defaultHarness ?? undefined);
  const picked = choice ?? usable[0]?.name;

  const only = rows?.length === 1 && view.defaultHarness === null ? usable[0]?.name : undefined;
  const answered = useRef(false);
  useEffect(() => {
    if (only === undefined || answered.current) return;
    answered.current = true;
    onSave({ defaultHarness: only });
  }, [only, onSave]);

  if (rows === undefined) {
    return (
      <TabStatus
        error={harnesses.isError ? harnesses.error : null}
        onRetry={() => void harnesses.refetch()}
      />
    );
  }
  return (
    <SettingsSection
      title="Harness"
      description="The coding agent new trees in this project run on. A tree keeps the one it started with."
      action={
        usable.length === rows.length ? undefined : (
          <Button
            type="button"
            variant="outline"
            className="h-11 md:h-9"
            disabled={harnesses.isFetching}
            onClick={() => void harnesses.refetch()}
          >
            {harnesses.isFetching ? <Spinner /> : null}
            Check again
          </Button>
        )
      }
    >
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          if (picked !== undefined) onSave({ defaultHarness: picked });
        }}
      >
        <RadioGroup
          aria-label="Default harness"
          value={picked ?? ""}
          onValueChange={(value) => setChoice(rows.find((row) => row.name === value)?.name)}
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
                <span className="text-pretty wrap-anywhere text-muted-foreground">
                  {row.summary}
                </span>
                {row.fixHint === undefined ? null : (
                  <span className="text-pretty wrap-anywhere">{row.fixHint}</span>
                )}
              </span>
            </label>
          ))}
        </RadioGroup>
      </form>
    </SettingsSection>
  );
}
