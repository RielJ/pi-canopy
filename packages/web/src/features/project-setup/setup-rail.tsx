import { cn } from "@/lib/utils";
import type { SetupStep } from "@pi-canopy/shared/project-setup/project-setup";
import { stepTitle } from "./setup-draft";

const STATUS_TEXT = { todo: "", done: ", done", skipped: ", skipped" } as const;

/** The steps in order; each opens on a press. A phone shows the numbers and names the open one. */
export function SetupRail({
  steps,
  current,
  onPick,
}: {
  steps: readonly SetupStep[];
  current: string | undefined;
  onPick: (step: string) => void;
}) {
  return (
    <nav aria-label="Setup steps" className="border-b px-4 md:px-7">
      <ol className="flex gap-2">
        {steps.map((step, index) => {
          const active = step.step === current;
          const title = stepTitle(step);
          return (
            <li key={step.step} className={cn("min-w-0 flex-1", active && "max-sm:flex-3")}>
              <button
                type="button"
                aria-current={active ? "step" : undefined}
                aria-label={`${index + 1} ${title}${STATUS_TEXT[step.status]}`}
                onClick={() => onPick(step.step)}
                className="flex min-h-14 w-full min-w-0 flex-col gap-2 pt-3 pb-3 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current]:text-foreground"
              >
                <span
                  aria-hidden
                  className={cn(
                    "h-0.5 w-full rounded-full bg-border",
                    step.status === "done" && "bg-primary/50",
                    active && "bg-primary",
                  )}
                />
                <span className="flex min-w-0 gap-1.5">
                  <span className="tabular-nums">{index + 1}</span>
                  <span className={cn("truncate", !active && "max-sm:hidden")}>{title}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
