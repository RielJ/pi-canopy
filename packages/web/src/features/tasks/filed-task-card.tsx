import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useActiveProjectId } from "@/features/projects/active-project";
import { apiErrorCode, errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import type { TaskKind, TaskRef } from "@pi-canopy/shared/tasks/task";
import { FileTaskResultSchema, type FileTaskResult } from "@pi-canopy/shared/tasks/task-tools";
import { BugIcon, CircleHelpIcon, LightbulbIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useUndoFileTask } from "./queries";

const KIND_ICONS: Record<TaskKind, LucideIcon> = {
  bug: BugIcon,
  question: CircleHelpIcon,
  feature: LightbulbIcon,
};

const KIND_LABELS: Record<TaskKind, string> = {
  bug: "Bug",
  question: "Question",
  feature: "Feature",
};

/**
 * A `file_task` result's `details` (tracker spec FR-A5), or undefined when they do not parse: an
 * old, failed or still-running call, which the transcript draws as a normal tool block.
 */
export function filedTaskResult(details: unknown): FileTaskResult | undefined {
  const parsed = FileTaskResultSchema.safeParse(details);
  return parsed.success ? parsed.data : undefined;
}

/** The Tracker's link to one task. The route lands with the Tracker page (slice 3). */
export function trackerTaskHref(projectId: string, taskId: string): string {
  return `/p/${encodeURIComponent(projectId)}/tracker?task=${encodeURIComponent(taskId)}`;
}

/**
 * FR-A5: one line for a `file_task` call. Filed shows the kind icon, the title as a link to the
 * Tracker and Undo, which deletes the task or drops it when it was already taken or waited on. A
 * duplicate filed nothing, so it names the match and has no Undo.
 */
export function FiledTaskCard({ result }: { result: FileTaskResult }) {
  if (result.outcome === "duplicate") {
    // The schema requires one match; `min(1)` does not narrow the array type.
    const [match] = result.matches;
    if (match === undefined) return null;
    return (
      <FiledRow kind={match.kind}>
        <span className="text-muted-foreground">Matched existing </span>
        <TaskLink task={match}>
          <code className="font-mono text-[0.8125rem]">{match.slug}</code>
        </TaskLink>
      </FiledRow>
    );
  }
  return <FiledTask task={result.task} />;
}

function FiledTask({ task }: { task: TaskRef }) {
  const undo = useUndoFileTask();
  let status: ReactNode = null;
  if (undo.isSuccess) {
    status =
      undo.data.outcome === "deleted" ? (
        <span>Undone</span>
      ) : (
        <span>Already taken; dropped instead</span>
      );
  } else if (undo.isError) {
    status = (
      <span role="alert" className="text-destructive">
        {apiErrorCode(undo.error) === "not_found" ? "Already removed" : errorMessage(undo.error)}
      </span>
    );
  }
  return (
    <FiledRow
      kind={task.kind}
      action={
        undo.isSuccess ? null : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="-my-1 shrink-0"
            disabled={undo.isPending}
            onClick={() => undo.mutate(task.id)}
            aria-label={`Undo filing ${task.title}`}
          >
            {undo.isPending ? <Spinner data-icon="inline-start" /> : null}
            Undo
          </Button>
        )
      }
    >
      <span className="text-muted-foreground">Filed </span>
      <TaskLink task={task} struck={undo.isSuccess}>
        {task.title}
      </TaskLink>
      {status === null ? null : (
        <span className="block text-xs text-muted-foreground" aria-live="polite">
          {status}
        </span>
      )}
    </FiledRow>
  );
}

function FiledRow({
  kind,
  action,
  children,
}: {
  kind: TaskKind;
  action?: ReactNode;
  children: ReactNode;
}) {
  const Icon = KIND_ICONS[kind];
  return (
    <div
      data-role="filed-task"
      className="flex min-h-10 min-w-0 items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2"
    >
      <Icon
        role="img"
        aria-label={KIND_LABELS[kind]}
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <p dir="auto" className="min-w-0 flex-1 text-sm text-pretty wrap-anywhere">
        {children}
      </p>
      {action}
    </div>
  );
}

function TaskLink({
  task,
  struck = false,
  children,
}: {
  task: TaskRef;
  struck?: boolean;
  children: ReactNode;
}) {
  const projectId = useActiveProjectId();
  const className = struck ? "text-muted-foreground line-through" : "font-medium text-foreground";
  if (projectId === undefined || struck) return <span className={className}>{children}</span>;
  return (
    <a
      href={trackerTaskHref(projectId, task.id)}
      className={cn(className, "underline-offset-2 hover:underline focus-visible:underline")}
    >
      {children}
    </a>
  );
}
