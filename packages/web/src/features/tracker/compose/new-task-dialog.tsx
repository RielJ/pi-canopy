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
import type { TaskPriority } from "@pi-canopy/shared/contract/tasks/task";
import { PlusIcon } from "lucide-react";
import { useId, useState } from "react";
import { PriorityPicker } from "../card/priority-picker";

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
  const id = useId();
  // SP-27: the user's pick, sent with the create; the naming model call never sets it.
  const [priority, setPriority] = useState<TaskPriority | undefined>(undefined);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-priority`} className="text-sm font-medium">
          Priority
        </span>
        <PriorityPicker value={priority} onChange={setPriority} labelledBy={`${id}-priority`} />
      </div>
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
          create.mutate(
            { requestId, text, priority },
            { onSuccess: ({ task }) => onCreated(task.id) },
          )
        }
      />
    </div>
  );
}
