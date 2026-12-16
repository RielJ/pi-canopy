import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Markdown } from "@/features/chat/content/markdown";
import { useThreads } from "@/features/chat-list/queries";
import { useTaskWrites } from "@/features/tasks/queries";
import { KIND_ICONS, KIND_LABELS } from "@/features/tasks/task-kind";
import { PriorityDot, priorityLabel } from "../card/priority-icon";
import { errorMessage } from "@/lib/api/errors";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import type { ChatRow } from "@pi-canopy/shared/contract/threads/chat-list";
import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { StartTaskButton } from "../compose/start-task-dialog";
import { TaskEditForm } from "./task-edit-form";

const STATE_LABEL = {
  ready: "Ready",
  taken: "Taken",
  waiting: "Waiting",
  done: "Done",
  dropped: "Dropped",
} as const satisfies Record<TaskRow["state"], string>;

/** FR-R8: Delete only when no thread ever took the task and no task waits on it. */
export function isReferenced(task: TaskRow, rows: readonly TaskRow[]): boolean {
  return task.threads.length > 0 || rows.some((r) => r.blockedBy.includes(task.id));
}

/**
 * The task sheet (tracker spec FR-R8): a side sheet on a desktop, a bottom sheet on a phone. It
 * opens while `?task=` names a known task.
 */
export function TaskSheet({
  projectId,
  taskId,
  rows,
  onOpenTask,
  onClose,
}: {
  projectId: string;
  taskId: string | undefined;
  rows: readonly TaskRow[] | undefined;
  onOpenTask(taskId: string): void;
  onClose(): void;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  const task = taskId === undefined ? undefined : rows?.find((r) => r.id === taskId);
  return (
    <Sheet open={task !== undefined} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent
        side={phone ? "bottom" : "right"}
        className={
          phone
            ? "max-h-[85dvh] gap-0 overflow-y-auto overscroll-contain rounded-t-xl pb-[env(safe-area-inset-bottom,0px)] [&_[data-slot=sheet-close]]:size-11"
            : "gap-0 overflow-y-auto overscroll-contain data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
        }
      >
        {task === undefined || rows === undefined ? null : (
          // Keyed: an Edit left open on one task never carries over to the next.
          <TaskSheetBody
            key={task.id}
            projectId={projectId}
            task={task}
            rows={rows}
            onOpenTask={onOpenTask}
            onClose={onClose}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function TaskSheetBody({
  projectId,
  task,
  rows,
  onOpenTask,
  onClose,
}: {
  projectId: string;
  task: TaskRow;
  rows: readonly TaskRow[];
  onOpenTask(taskId: string): void;
  onClose(): void;
}) {
  const [editing, setEditing] = useState(false);
  const writes = useTaskWrites(projectId);
  const threads = useThreads(false).data;
  const Icon = KIND_ICONS[task.kind];
  const blockedBy = task.blockedBy
    .map((id) => rows.find((r) => r.id === id))
    .filter((r) => r !== undefined);
  const blocks = rows.filter((r) => r.blockedBy.includes(task.id));
  const taker = task.takenBy === null ? undefined : threads?.find((t) => t.id === task.takenBy);
  const past = task.threads.filter((id) => id !== task.takenBy);
  const pending = writes.close.isPending || writes.reopen.isPending || writes.remove.isPending;
  const failure = [writes.close, writes.reopen, writes.remove].find((m) => m.isError)?.error;

  return (
    <>
      <SheetHeader className="gap-2 pr-14">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Icon aria-hidden className="size-3.5" />
            {KIND_LABELS[task.kind]}
          </span>
          {/* SP-29: the priority, or "No priority". */}
          <span className="inline-flex items-center gap-1">
            <PriorityDot priority={task.priority} />
            {priorityLabel(task.priority)}
          </span>
          <code className="min-w-0 truncate font-mono">{task.slug}</code>
          <Badge variant="secondary">{STATE_LABEL[task.state]}</Badge>
        </div>
        <SheetTitle dir="auto" className="text-pretty wrap-anywhere">
          {task.title}
        </SheetTitle>
        <SheetDescription className="sr-only">
          {KIND_LABELS[task.kind]} {task.slug}, {STATE_LABEL[task.state]},{" "}
          {priorityLabel(task.priority)}
        </SheetDescription>
        {task.tags.length === 0 ? null : (
          <ul aria-label="Tags" className="flex flex-wrap gap-1">
            {task.tags.map((tag) => (
              <li key={tag}>
                <Badge variant="outline">#{tag}</Badge>
              </li>
            ))}
          </ul>
        )}
      </SheetHeader>
      <div className="flex flex-col gap-5 px-4 pb-4">
        {editing ? (
          <TaskEditForm projectId={projectId} task={task} onDone={() => setEditing(false)} />
        ) : task.body.trim() === "" ? (
          <p className="text-sm text-muted-foreground">No description.</p>
        ) : (
          <Markdown text={task.body} />
        )}
        <TaskLinks title="Blocked by" tasks={blockedBy} onOpenTask={onOpenTask} />
        <TaskLinks title="Blocks" tasks={blocks} onOpenTask={onOpenTask} />
        {task.takenBy === null && past.length === 0 ? null : (
          <section className="flex flex-col gap-1.5">
            <h3 className="section-label">Threads</h3>
            <ul className="flex flex-col gap-1 text-sm">
              {task.takenBy === null ? null : (
                <li>
                  <ThreadLink projectId={projectId} id={task.takenBy} threads={threads} />
                  <span className="text-muted-foreground"> · taking it</span>
                </li>
              )}
              {past.map((id) => (
                <li key={id}>
                  <ThreadLink projectId={projectId} id={id} threads={threads} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {failure === undefined || failure === null ? null : (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(failure)}</AlertDescription>
          </Alert>
        )}
      </div>
      {editing ? null : (
        <SheetFooter className="flex-row flex-wrap gap-2 border-t">
          <StartTaskButton task={task} />
          {taker === undefined ? null : (
            <Button asChild>
              <Link
                to="/p/$projectId/r/$rootId/t/$threadId"
                params={{ projectId, rootId: taker.rootId, threadId: taker.id }}
              >
                Open thread
              </Link>
            </Button>
          )}
          <Button type="button" variant="outline" onClick={() => setEditing(true)}>
            Edit
          </Button>
          {task.closed === null ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => writes.close.mutate({ taskId: task.id, closed: "done" })}
              >
                {writes.close.isPending ? <Spinner data-icon="inline-start" /> : null}
                Close as done
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => writes.close.mutate({ taskId: task.id, closed: "dropped" })}
              >
                Drop
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => writes.reopen.mutate(task.id)}
            >
              {writes.reopen.isPending ? <Spinner data-icon="inline-start" /> : null}
              Reopen
            </Button>
          )}
          {isReferenced(task, rows) ? null : (
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              onClick={() => writes.remove.mutate(task.id, { onSuccess: onClose })}
            >
              {writes.remove.isPending ? <Spinner data-icon="inline-start" /> : null}
              Delete
            </Button>
          )}
        </SheetFooter>
      )}
    </>
  );
}

function TaskLinks({
  title,
  tasks,
  onOpenTask,
}: {
  title: string;
  tasks: readonly TaskRow[];
  onOpenTask(taskId: string): void;
}) {
  if (tasks.length === 0) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="section-label">{title}</h3>
      <ul aria-label={title} className="flex flex-col gap-0.5">
        {tasks.map((t) => {
          const Icon = KIND_ICONS[t.kind];
          return (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => onOpenTask(t.id)}
                className="flex min-h-10 w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span
                  dir="auto"
                  className={
                    t.closed === null ? "min-w-0 truncate" : "min-w-0 truncate line-through"
                  }
                >
                  {t.title}
                </span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {STATE_LABEL[t.state]}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ThreadLink({
  projectId,
  id,
  threads,
}: {
  projectId: string;
  id: string;
  threads: readonly ChatRow[] | undefined;
}) {
  const thread = threads?.find((t) => t.id === id);
  if (thread === undefined) return <code className="font-mono text-muted-foreground">{id}</code>;
  return (
    <Link
      to="/p/$projectId/r/$rootId/t/$threadId"
      params={{ projectId, rootId: thread.rootId, threadId: thread.id }}
      className="font-medium underline-offset-2 hover:underline focus-visible:underline"
      dir="auto"
    >
      {thread.title}
    </Link>
  );
}
