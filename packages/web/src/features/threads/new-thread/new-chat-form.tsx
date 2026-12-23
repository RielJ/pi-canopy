import { useCreateRoot } from "@/features/chat-list/queries";
import { useActiveProject } from "@/features/projects/active-project";
import { errorMessage } from "@/lib/api/errors";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { BranchPicker } from "./branch-picker";
import { NewThreadComposer, type NewThreadSubmission } from "./new-thread-composer";

/** The composer that starts a session in the active project, then opens it. */
export function NewChatForm({
  label,
  placeholder,
  hint,
}: {
  label: string;
  placeholder: string;
  hint: string;
}) {
  const navigate = useNavigate();
  const { projectId, project } = useActiveProject();
  const createRoot = useCreateRoot();
  const [baseBranch, setBaseBranch] = useState<string | null>(null);

  const submit = async ({ requestId, text, images, settings }: NewThreadSubmission) => {
    if (project === undefined) return;
    try {
      const { tree: root } = await createRoot.mutateAsync({
        requestId,
        projectId,
        repoPath: project.path,
        message: text,
        ...(images.length === 0 ? {} : { images: [...images] }),
        ...(settings === undefined ? {} : { settings }),
        ...(baseBranch === null ? {} : { baseBranch }),
      });
      toast.success(`Started “${root.title}”`);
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
