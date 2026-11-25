import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTaskWrites } from "@/features/tasks/queries";
import { NewThreadComposer } from "@/features/threads/new-thread/new-thread-composer";
import { errorMessage } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

/**
 * + New task (tracker spec FR-R10): the shared composer with no model, branch or skill picker.
 * Send files the task at once (first line as the title, kind `question`); a background call names
 * it. `onCreated` opens the new task's sheet.
 */
export function NewTaskButton({
  projectId,
  className,
  onCreated,
}: {
  projectId: string;
  className?: string;
  onCreated(taskId: string): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" className={cn(className)} onClick={() => setOpen(true)}>
        <PlusIcon data-icon="inline-start" />
        New task
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>New task</DialogTitle>
            <DialogDescription className="sr-only">
              Describe a bug, question or feature. Its first line becomes the title.
            </DialogDescription>
          </DialogHeader>
          {open ? (
            <NewTaskForm
              projectId={projectId}
              onCreated={(taskId) => {
                setOpen(false);
                onCreated(taskId);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function NewTaskForm({
  projectId,
  onCreated,
}: {
  projectId: string;
  onCreated(taskId: string): void;
}) {
  const { create } = useTaskWrites(projectId);
  return (
    <NewThreadComposer
      projectId={projectId}
      label="New task"
      textboxLabel="Task"
      placeholder="What's the bug, question or feature?"
      hint="Send files it now. The first line is its title until it is named."
      pending={create.isPending}
      error={create.isError ? errorMessage(create.error) : undefined}
      hidePickers
      onSubmit={({ requestId, text }) =>
        create.mutate({ requestId, text }, { onSuccess: ({ task }) => onCreated(task.id) })
      }
    />
  );
}
