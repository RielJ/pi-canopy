import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { CloseTreeRequest } from "@pi-canopy/shared/contract/tree/tree-requests";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { TreeTarget } from "./close-tree";

/**
 * Close and Reopen change which lists hold the tree: the thread lists (open or archived), the
 * roots (`archived`, `closed`), the Chats and Tracker rows and the tasks (the taken task closes or
 * reopens). The graph and Next follow from the server's pushes.
 */
function useInvalidateTreeLists() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      ["threads", "roots", "tracker", "tasks"].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] }),
      ),
    );
}

export type CloseTreeInput = Omit<CloseTreeRequest, "requestId"> & {
  /** The root HEAD or a feature's driver. */
  readonly threadId: string;
  /** Same `requestId` for a retry of the same submission (spec §5.4). */
  readonly requestId: string;
};

/**
 * `POST /threads/:id/close-tree`. No toast on failure: the Close dialog shows a 409 `tree_busy`'s
 * running threads, or the error, and stays open for a retry.
 */
export function useCloseTree() {
  const invalidate = useInvalidateTreeLists();
  return useMutation({
    mutationFn: ({ threadId, requestId, ...body }: CloseTreeInput) =>
      contractRequest("closeTree", { params: { id: threadId }, body, requestId }),
    onSuccess: invalidate,
  });
}

/** `POST /threads/:id/reopen-tree`: `threadId` is the closed root HEAD or its driver. */
export function useReopenTree() {
  const invalidate = useInvalidateTreeLists();
  return useMutation({
    mutationFn: ({ threadId }: Pick<TreeTarget, "threadId">) =>
      contractRequest("reopenTree", { params: { id: threadId }, body: {} }),
    onSuccess: invalidate,
  });
}

/** Reopen with its toasts, for the ⋯ menu, the closed-tree banner and a Chats row. */
export function useReopenTreeAction() {
  const reopen = useReopenTree();
  return {
    pending: reopen.isPending,
    reopen: (target: Pick<TreeTarget, "threadId" | "title">) =>
      reopen.mutate(
        { threadId: target.threadId },
        {
          onSuccess: () => toast.success(`Reopened “${target.title}”`),
          onError: (error) =>
            toast.error(`Couldn't reopen “${target.title}”`, { description: errorMessage(error) }),
        },
      ),
  };
}
