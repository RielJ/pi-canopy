import { apiRequest, errorMessage } from "@/lib/api";
import type {
  AddBranchRequest,
  ForkRequest,
  SideQuestRequest,
  ThreadMode,
} from "@pi-canopy/shared";
import { useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

/**
 * Branch actions (FR-5 to FR-7, FR-22). None is optimistic: a fork or side quest creates a
 * conversation, and Complete starts a turn, so the card and banner change when the server pushes
 * `thread.forks`. Every failure shows as a toast; the dialog that sent it stays open for a retry.
 */

/** Same `requestId` for a retry of the same dialog submission (spec §5.4). */
type WithRequestId = { readonly requestId: string };

function useInvalidateThreads() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ["threads"] });
}

function failed(action: string) {
  return (error: unknown) => {
    toast.error(`Couldn't ${action}`, { description: errorMessage(error) });
  };
}

export type ForkInput = Omit<ForkRequest, "requestId"> & WithRequestId;

/** POST /threads/:id/fork. No anchor means the latest entry (W3). */
export function useFork(threadId: string) {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["fork", threadId],
    mutationFn: ({ requestId, ...body }: ForkInput) =>
      apiRequest("fork", { params: { id: threadId }, body, requestId }),
    onSuccess: invalidate,
    onError: failed("fork the conversation"),
  });
}

export type SideQuestInput = Omit<SideQuestRequest, "requestId"> & WithRequestId;

/** POST /threads/:id/side-quest (W4). */
export function useSideQuest(threadId: string) {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["sideQuest", threadId],
    mutationFn: ({ requestId, ...body }: SideQuestInput) =>
      apiRequest("sideQuest", { params: { id: threadId }, body, requestId }),
    onSuccess: invalidate,
    onError: failed("start the side quest"),
  });
}

/**
 * PATCH /threads/:id `{ mode }` on a branch just forked: a fork starts in its parent's mode, so a
 * different default mode is set after it exists. `requestId` derives from the fork's, so a retry
 * of the same submission changes the mode once.
 */
export function useSetBranchMode() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["setBranchMode"],
    mutationFn: ({
      threadId,
      mode,
      requestId,
    }: { threadId: string; mode: ThreadMode } & WithRequestId) =>
      apiRequest("patchThread", { params: { id: threadId }, body: { mode }, requestId }),
    onSuccess: invalidate,
    onError: failed("set the branch's mode"),
  });
}

export type AddBranchInput = {
  readonly title: string;
  readonly brief: string;
  readonly mode: ThreadMode;
} & WithRequestId &
  Pick<AddBranchRequest, "dependsOn">;

/** POST /threads/:id/branches: a draft branch in the parent's open group (FR-7). */
export function useAddBranch(parentId: string) {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["addBranch", parentId],
    mutationFn: ({ requestId, ...body }: AddBranchInput) =>
      apiRequest("addBranch", { params: { id: parentId }, body, requestId }),
    onSuccess: invalidate,
    onError: failed("add the branch"),
  });
}

const COMPLETE_KEY = ["complete"] as const;

/** POST /threads/:id/complete without a summary: starts the branch's completion turn (W6). */
export function useCompleteBranch() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: COMPLETE_KEY,
    mutationFn: ({ threadId }: { threadId: string; title: string }) =>
      apiRequest("complete", { params: { id: threadId }, body: {} }),
    onSuccess: (_data, { title }) => {
      toast(`Completing “${title}”`, {
        description: "The branch is writing its summary.",
      });
      return invalidate();
    },
    onError: failed("complete the branch"),
  });
}

/** Branch ids whose Complete request is in flight, across every Complete button. */
export function useCompletingIds(): ReadonlySet<string> {
  const ids = useMutationState({
    filters: { mutationKey: COMPLETE_KEY, status: "pending" },
    select: (mutation) => {
      const variables: unknown = mutation.state.variables;
      return typeof variables === "object" && variables !== null && "threadId" in variables
        ? String(variables.threadId)
        : "";
    },
  });
  return new Set(ids);
}

export type DropInput = { readonly threadId: string; readonly reason?: string } & WithRequestId;

/** POST /threads/:id/drop: the branch becomes Dropped and its run is aborted (W6, FR-22). */
export function useDropBranch() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["drop"],
    mutationFn: ({ threadId, requestId, reason }: DropInput) =>
      apiRequest("drop", {
        params: { id: threadId },
        body: reason === undefined ? {} : { reason },
        requestId,
      }),
    onSuccess: invalidate,
    onError: failed("drop the branch"),
  });
}

/** POST /forks/:groupId/cancel: drops every branch that has not settled (W6). */
export function useCancelFork() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["cancelFork"],
    mutationFn: ({ groupId, requestId }: { groupId: string } & WithRequestId) =>
      apiRequest("cancelFork", { params: { groupId }, body: {}, requestId }),
    onSuccess: invalidate,
    onError: failed("cancel the fork"),
  });
}
