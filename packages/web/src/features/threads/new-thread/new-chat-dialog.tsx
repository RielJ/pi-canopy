import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCreateRoot } from "@/features/chat-list/queries";
import { useActiveProject } from "@/features/projects/active-project";
import { errorMessage } from "@/lib/api/errors";
import type { CreateTreeResponse } from "@pi-canopy/shared/contract/tree/tree-routes";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { BranchPicker } from "./branch-picker";
import { NewThreadComposer, type NewThreadSubmission } from "./new-thread-composer";

/**
 * New chat (W1): a dialog that holds only the new-thread composer. The chat starts in the active
 * project's repo; the server titles it from the first message. The base branch is the checked-out
 * one unless the user picks another. After the create it opens the new HEAD chat, or hands the
 * root to `onCreated` instead (the graph's New root).
 */
export function NewChatDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Runs after a root is created, instead of opening its HEAD chat. */
  onCreated?: (root: CreateTreeResponse) => void;
}) {
  const close = (next: boolean) => onOpenChange(next);
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New chat</DialogTitle>
          <DialogDescription className="sr-only">
            Start a chat in this project's repo. The first message names it.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so a closed dialog forgets the draft and the last error. */}
        {open ? <NewChatForm onDone={() => close(false)} onCreated={onCreated} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function NewChatForm({
  onDone,
  onCreated,
}: {
  onDone: () => void;
  onCreated?: (root: CreateTreeResponse) => void;
}) {
  const navigate = useNavigate();
  const { projectId, project } = useActiveProject();
  const createRoot = useCreateRoot();
  const [baseBranch, setBaseBranch] = useState<string | null>(null);

  const submit = async ({ requestId, text, images, settings }: NewThreadSubmission) => {
    if (project === undefined) return;
    try {
      const created = await createRoot.mutateAsync({
        requestId,
        projectId,
        repoPath: project.path,
        message: text,
        ...(images.length === 0 ? {} : { images: [...images] }),
        ...(settings === undefined ? {} : { settings }),
        ...(baseBranch === null ? {} : { baseBranch }),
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
        from: "/p/$projectId",
        to: "/p/$projectId/r/$rootId/t/$threadId",
        params: { rootId: root.id, threadId: root.id },
      });
    } catch {
      // The composer shows `createRoot.error`.
    }
  };

  return (
    <NewThreadComposer
      projectId={projectId}
      label="New chat"
      textboxLabel="First message"
      placeholder="What should this chat work on?"
      hint="Send starts the chat in Discuss. Its first line becomes the title."
      // The project record names the repo; until it loads there is nothing to send to.
      pending={createRoot.isPending || project === undefined}
      error={createRoot.isError ? errorMessage(createRoot.error) : undefined}
      leading={<BranchPicker projectId={projectId} value={baseBranch} onChange={setBaseBranch} />}
      requestKey={{ baseBranch }}
      onSubmit={(submission) => void submit(submission)}
    />
  );
}
