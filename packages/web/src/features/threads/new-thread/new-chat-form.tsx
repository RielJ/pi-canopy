import { useCreateRoot } from "@/features/chat-list/queries";
import { useActiveProject } from "@/features/projects/active-project";
import { errorMessage } from "@/lib/api/errors";
import type { CreateTreeResponse } from "@pi-canopy/shared/tree/tree-routes";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { BranchPicker } from "./branch-picker";
import { NewThreadComposer, type NewThreadSubmission } from "./new-thread-composer";

/**
 * The composer that creates a tree in the active project's repo, in the New chat dialog and on
 * Terminals' New session page. Then it opens the head, or hands the tree to `onCreated` instead.
 */
export function NewChatForm({
  label,
  placeholder,
  hint,
  onDone,
  onCreated,
}: {
  label: string;
  placeholder: string;
  hint: string;
  /** Runs once the tree exists, before it opens. */
  onDone?: () => void;
  onCreated?: ((root: CreateTreeResponse) => void) | undefined;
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
      onDone?.();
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
      label={label}
      textboxLabel="First message"
      placeholder={placeholder}
      hint={hint}
      // The project record names the repo; until it loads there is nothing to send to.
      pending={createRoot.isPending || project === undefined}
      error={createRoot.isError ? errorMessage(createRoot.error) : undefined}
      leading={<BranchPicker projectId={projectId} value={baseBranch} onChange={setBaseBranch} />}
      requestKey={{ baseBranch }}
      onSubmit={(submission) => void submit(submission)}
    />
  );
}
