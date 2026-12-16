import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCreateRoot } from "@/features/chat-list/queries";
import { useActiveProject } from "@/features/projects/active-project";
import { BranchPicker } from "@/features/threads/new-thread/branch-picker";
import {
  NewThreadComposer,
  type NewThreadSubmission,
} from "@/features/threads/new-thread/new-thread-composer";
import { errorMessage } from "@/lib/api/errors";
import type { CreateTreeResponse } from "@pi-canopy/shared/contract/tree/tree-routes";
import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";
import { useNavigate } from "@tanstack/react-router";
import { PlayIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

/**
 * The sheet's Start control (tracker spec FR-R9): a button that opens the Start dialog. The button
 * shows only while nobody holds the task, but an open dialog stays when another thread takes it
 * meanwhile, so the draft survives and Send shows the server's `task_taken`.
 */
export function StartTaskButton({ task }: { task: TaskRow }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {task.takenBy === null && task.closed === null ? (
        <Button type="button" onClick={() => setOpen(true)}>
          <PlayIcon data-icon="inline-start" />
          Start
        </Button>
      ) : null}
      <StartTaskDialog task={task} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** The Start dialog, opened by the sheet's Start button or a card's ⋯ menu (SP-20). */
export function StartTaskDialog({
  task,
  open,
  onOpenChange,
}: {
  task: TaskRow;
  open: boolean;
  onOpenChange(open: boolean): void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Start a chat</DialogTitle>
          <DialogDescription className="sr-only">
            Start a chat that takes this task. The task's title and description are its brief.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so a closed dialog forgets the draft and the last error. */}
        {open ? <StartTaskForm task={task} onDone={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The shared new-thread composer with a removable `Task: <title>` chip. With the chip, Send may
 * be empty: the server puts the task's title and body in the first message and the root takes the
 * task. Without it, this is a plain New chat. After the create it opens the new HEAD chat, or
 * hands the root to `onCreated` instead (the graph's From Seeds, FR-G1).
 */
export function StartTaskForm({
  task,
  onDone,
  onCreated,
}: {
  task: TaskRow;
  onDone(): void;
  /** Runs after a root is created, instead of opening its HEAD chat. */
  onCreated?: (root: CreateTreeResponse) => void;
}) {
  const navigate = useNavigate();
  const { projectId, project } = useActiveProject();
  const createRoot = useCreateRoot();
  const [withTask, setWithTask] = useState(true);
  const [baseBranch, setBaseBranch] = useState<string | null>(null);

  const submit = async ({ requestId, text, images, settings }: NewThreadSubmission) => {
    if (project === undefined) return;
    try {
      const created = await createRoot.mutateAsync({
        requestId,
        projectId,
        repoPath: project.path,
        ...(text === "" ? {} : { message: text }),
        ...(images.length === 0 ? {} : { images: [...images] }),
        ...(settings === undefined ? {} : { settings }),
        ...(baseBranch === null ? {} : { baseBranch }),
        ...(withTask ? { task: { from: "existing" as const, taskId: task.id } } : {}),
      });
      const { tree: root } = created;
      onDone();
      toast.success(`Started “${root.title}”`);
      if (onCreated !== undefined) {
        onCreated(created);
        return;
      }
      // The HEAD thread's id is the root id (spec §5.2).
      await navigate({
        to: "/p/$projectId/r/$rootId/t/$threadId",
        params: { projectId, rootId: root.id, threadId: root.id },
      });
    } catch {
      // The composer shows `createRoot.error`.
    }
  };

  const hint = !withTask
    ? "Send starts a chat in Discuss, with no task."
    : task.state === "waiting"
      ? "This task waits on other tasks. The chat can start now; a Build waits until they are done."
      : "Send starts the chat with this task as its brief. Add a message to steer it.";

  return (
    <NewThreadComposer
      projectId={projectId}
      label="Start task"
      textboxLabel="First message"
      placeholder={withTask ? "Anything to add? (optional)" : "What should this chat work on?"}
      hint={hint}
      pending={createRoot.isPending || project === undefined}
      error={createRoot.isError ? errorMessage(createRoot.error) : undefined}
      allowEmpty={withTask}
      chips={
        withTask ? (
          <Badge variant="secondary" className="h-7 max-w-full gap-1 pr-0.5 pl-2.5">
            <span className="min-w-0 truncate" dir="auto">
              Task: {task.title}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="shrink-0 rounded-full pointer-coarse:size-8"
              aria-label="Remove task"
              onClick={() => setWithTask(false)}
            >
              <XIcon />
            </Button>
          </Badge>
        ) : undefined
      }
      leading={<BranchPicker projectId={projectId} value={baseBranch} onChange={setBaseBranch} />}
      requestKey={{ baseBranch, withTask, taskId: task.id }}
      onSubmit={(submission) => void submit(submission)}
    />
  );
}
