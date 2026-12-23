import { Button } from "@/components/ui/button";
import type { ProjectSetupView } from "@pi-canopy/shared/project-setup/project-setup";
import { CheckIcon, SkipForwardIcon } from "lucide-react";
import type { ReactNode } from "react";
import { stepSummary, stepTitle } from "./setup-draft";

/** Every step answered: what each one holds, and where to go next. */
export function SetupSummary({
  name,
  view,
  onEdit,
  actions,
}: {
  name: string;
  view: ProjectSetupView;
  onEdit: (step: string) => void;
  actions: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-8 md:px-7">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="text-base font-semibold wrap-anywhere">{name} is set up</h2>
        <p className="text-sm text-pretty text-muted-foreground">
          Change any of it later in Settings.
        </p>
      </div>
      <ul aria-label="Setup" className="flex flex-col divide-y">
        {view.steps.map((step) => {
          const title = stepTitle(step);
          const skipped = step.status === "skipped";
          const detail = skipped ? undefined : stepSummary(view, step);
          return (
            <li key={step.step} className="flex min-w-0 items-start gap-3 py-3">
              <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted">
                {skipped ? (
                  <SkipForwardIcon aria-hidden className="size-3.5 text-muted-foreground" />
                ) : (
                  <CheckIcon aria-hidden className="size-3.5 text-primary" />
                )}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium">{title}</span>
                  <span className="text-xs text-muted-foreground">
                    {skipped ? "Skipped" : "Set"}
                  </span>
                </p>
                {detail === undefined ? null : (
                  <p className="wrap-anywhere text-muted-foreground">{detail}</p>
                )}
              </div>
              <Button
                type="button"
                variant="ghost"
                aria-label={`Edit ${title}`}
                className="h-11 md:h-8"
                onClick={() => onEdit(step.step)}
              >
                Edit
              </Button>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-col gap-2 sm:flex-row">{actions}</div>
    </div>
  );
}
