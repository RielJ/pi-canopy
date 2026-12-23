import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useProjects } from "@/features/settings/queries";
import { TabStatus } from "@/features/settings/settings-form-status";
import { SettingsSection } from "@/features/settings/settings-section";
import { LEFT_COLUMN_QUERY } from "@/features/chat/page-frame";
import { errorMessage } from "@/lib/api/errors";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";
import type { ProjectSetupView, SetupStep } from "@pi-canopy/shared/project-setup/project-setup";
import type { ProjectView } from "@pi-canopy/shared/projects/project";
import { CirclePauseIcon, FolderGit2Icon, GitBranchIcon } from "lucide-react";
import { useId, useState, type ComponentType, type ReactNode } from "react";
import { pendingOn } from "./agent/proposal-card";
import { SetupAgentColumn, SetupAgentPeek } from "./agent/setup-agent";
import { ChecksStep, WorktreeStep } from "./core-steps";
import { HarnessStep } from "./harness-step";
import { useProjectSetup, usePutProjectSetup, type SetupChange } from "./queries";
import { SetupRail } from "./setup-rail";
import { SetupSummary } from "./setup-summary";

/** The web side of the steps harness adapters add, by step id. Each saves its own changes. */
export type HarnessSetupSteps = Readonly<Record<string, HarnessSetupStep | undefined>>;

type HarnessSetupStep = {
  readonly Body: ComponentType<{ projectId: string }>;
  /** Follows "Skip" on the button: what skipping keeps. */
  readonly SkipNote?: ComponentType<{ projectId: string }>;
};

/** The agent runs on the project's harness, and closes when setup is done (PS-1a). */
const hasAgent = (view: ProjectSetupView): boolean =>
  view.phase !== "done" && view.defaultHarness !== null;

/**
 * First-time project setup (PS-1): one step at a time, each with Skip but the first, and Finish
 * later for the rest. Without a step picked it opens the first unanswered one, or the summary.
 */
export function ProjectSetupPage({
  projectId,
  harnessSteps,
  onLeave,
  summaryActions,
}: {
  projectId: string;
  harnessSteps: HarnessSetupSteps;
  /** After Finish later. */
  onLeave: () => void;
  summaryActions: ReactNode;
}) {
  const setup = useProjectSetup(projectId);
  const projects = useProjects();
  const project = projects.data?.projects.find((one) => one.id === projectId);
  // With the agent beside them, the steps and the chat each scroll inside the card.
  const isSplit = setup.data !== undefined && hasAgent(setup.data);
  return (
    <div className={cn("mx-auto w-full max-w-4xl md:px-4 md:py-8", isSplit && "lg:max-w-6xl")}>
      <div
        className={cn(
          "flex min-h-[calc(100dvh-8rem)] flex-col bg-card md:min-h-[36rem] md:rounded-2xl md:border",
          isSplit && "lg:h-[calc(100dvh-var(--app-header-h)-4rem)]",
        )}
      >
        <ProjectHeader project={project} />
        {setup.data === undefined ? (
          <TabStatus
            error={setup.isError ? setup.error : null}
            onRetry={() => void setup.refetch()}
          />
        ) : (
          <SetupSteps
            projectId={projectId}
            name={project?.name ?? "This project"}
            view={setup.data}
            harnessSteps={harnessSteps}
            onLeave={onLeave}
            summaryActions={summaryActions}
          />
        )}
      </div>
    </div>
  );
}

function ProjectHeader({ project }: { project: ProjectView | undefined }) {
  return (
    <header className="flex min-w-0 items-center gap-3 border-b px-4 py-4 md:px-7 md:py-5">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 text-primary">
        <FolderGit2Icon aria-hidden className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <h1 className="truncate font-semibold" title={project?.name}>
          {project?.name ?? "Project setup"}
        </h1>
        {project === undefined ? null : (
          <p className="truncate font-mono text-xs text-muted-foreground" title={project.path}>
            {project.path}
          </p>
        )}
      </div>
      {project === undefined ? null : (
        <p className="flex max-w-[40%] min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate" title={project.baseBranch}>
            {project.baseBranch}
          </span>
        </p>
      )}
    </header>
  );
}

function SetupSteps({
  projectId,
  name,
  view,
  harnessSteps,
  onLeave,
  summaryActions,
}: {
  projectId: string;
  name: string;
  view: ProjectSetupView;
  harnessSteps: HarnessSetupSteps;
  onLeave: () => void;
  summaryActions: ReactNode;
}) {
  const formId = useId();
  const put = usePutProjectSetup(projectId);
  const { mutate } = put;
  const isWide = useMediaQuery(LEFT_COLUMN_QUERY);
  const [picked, setPicked] = useState<string>();
  const { steps } = view;
  const open = steps.filter((one) => one.status === "todo");
  const step = steps.find((one) => one.step === picked) ?? open[0];

  const answer = (args: { step: SetupStep; status: "done" | "skipped"; change?: SetupChange }) => {
    const left = steps.some((one) => one.status === "todo" && one.step !== args.step.step);
    mutate(
      {
        ...args.change,
        steps: [{ step: args.step.step, status: args.status }],
        phase: left ? "setup" : "done",
      },
      { onSuccess: () => setPicked(undefined) },
    );
  };
  const pick = (next: string | undefined) => {
    put.reset();
    setPicked(next);
  };

  if (step === undefined) {
    return <SetupSummary name={name} view={view} onEdit={pick} actions={summaryActions} />;
  }
  const last = open.every((one) => one.step === step.step);
  const SkipNote = step.owner === "harness" ? harnessSteps[step.step]?.SkipNote : undefined;
  const undecided = pendingOn(view, step.step).length;
  const pending = view.proposals.filter((one) => one.status === "pending").length;
  return (
    <>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <SetupRail
            steps={steps}
            current={step.step}
            toReview={(one) => pendingOn(view, one).length}
            onPick={pick}
          />
          <div
            key={step.step}
            className="min-h-0 min-w-0 flex-1 px-4 py-5 md:px-7 lg:overflow-y-auto lg:overscroll-contain"
          >
            <StepBody
              step={step}
              projectId={projectId}
              view={view}
              formId={formId}
              harnessSteps={harnessSteps}
              onSave={(change) => answer({ step, status: "done", change })}
            />
          </div>
        </div>
        {isWide && hasAgent(view) ? (
          <SetupAgentColumn projectId={projectId} pending={pending} />
        ) : null}
      </div>
      <footer className="sticky bottom-0 flex flex-col gap-2 border-t bg-card px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:rounded-b-2xl md:px-7">
        {!isWide && hasAgent(view) ? (
          <SetupAgentPeek projectId={projectId} pending={pending} />
        ) : null}
        {put.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(put.error)}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {open.length === 0 ? (
            <Button
              type="button"
              variant="ghost"
              className="mr-auto h-11 md:h-9"
              onClick={() => pick(undefined)}
            >
              Cancel
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              className="mr-auto -ml-2 h-11 px-2 md:h-9"
              disabled={put.isPending}
              onClick={() => mutate({ phase: "paused" }, { onSuccess: onLeave })}
            >
              <CirclePauseIcon data-icon="inline-start" />
              Finish later
            </Button>
          )}
          <div className="flex items-center gap-2">
            {undecided === 0 ? null : (
              <span className="text-xs text-muted-foreground max-md:hidden">
                {undecided} undecided
              </span>
            )}
            {step.owner === "core" && step.step === "harness" ? null : (
              <Button
                type="button"
                variant="outline"
                className="h-11 md:h-9"
                disabled={put.isPending}
                onClick={() => answer({ step, status: "skipped" })}
              >
                Skip
                {SkipNote === undefined ? null : <SkipNote projectId={projectId} />}
              </Button>
            )}
            <Button type="submit" form={formId} className="h-11 md:h-9" disabled={put.isPending}>
              {put.isPending ? <Spinner /> : null}
              {last ? "Save and finish" : "Save and continue"}
            </Button>
          </div>
        </div>
      </footer>
    </>
  );
}

function StepBody({
  step,
  projectId,
  view,
  formId,
  harnessSteps,
  onSave,
}: {
  step: SetupStep;
  projectId: string;
  view: ProjectSetupView;
  formId: string;
  harnessSteps: HarnessSetupSteps;
  onSave: (change: SetupChange) => void;
}) {
  if (step.owner === "core") {
    switch (step.step) {
      case "harness":
        return <HarnessStep view={view} formId={formId} onSave={onSave} />;
      case "checks":
        return <ChecksStep projectId={projectId} view={view} formId={formId} onSave={onSave} />;
      case "worktree":
        return <WorktreeStep projectId={projectId} view={view} formId={formId} onSave={onSave} />;
      default: {
        const _exhaustive: never = step;
        return _exhaustive;
      }
    }
  }
  const Body = harnessSteps[step.step]?.Body;
  return (
    <>
      {/* Beside the step, not around it: the step's own dialogs hold forms. */}
      <form
        id={formId}
        onSubmit={(event) => {
          event.preventDefault();
          onSave({});
        }}
      />
      {Body === undefined ? (
        <SettingsSection
          title={step.title}
          description="This version of the app has no page for this step. Skip it."
        />
      ) : (
        <Body projectId={projectId} />
      )}
    </>
  );
}
