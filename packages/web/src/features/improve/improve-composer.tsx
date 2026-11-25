import { NewThreadComposer } from "@/features/threads/new-thread/new-thread-composer";
import { errorMessage } from "@/lib/api/errors";
import { useNavigate } from "@tanstack/react-router";
import type { Ref } from "react";
import { useStartImprove } from "./queries";

/**
 * FR-I1: describe a feature for this project. Send calls `POST /projects/:id/improve` with the
 * draft and the picked model, then opens the new driver. Every driver starts in Discuss (FR-I2),
 * so there is no mode chip; the hint under the card says so.
 */
export function ImproveComposer({
  projectId,
  inputRef,
}: {
  projectId: string;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const navigate = useNavigate();
  const start = useStartImprove(projectId);

  return (
    <NewThreadComposer
      projectId={projectId}
      label="Describe a change"
      textboxLabel="Change description"
      placeholder="Describe a feature to build…"
      hint="Send opens a planning chat. Nothing is built until you approve."
      pending={start.isPending}
      error={start.isError ? errorMessage(start.error) : undefined}
      inputRef={inputRef}
      onSubmit={({ images, ...submission }) =>
        start.mutate(
          { ...submission, images: [...images] },
          {
            onSuccess: ({ threadId }) =>
              void navigate({
                from: "/p/$projectId",
                to: "/p/$projectId/improve/t/$threadId",
                params: { threadId },
              }),
          },
        )
      }
    />
  );
}
