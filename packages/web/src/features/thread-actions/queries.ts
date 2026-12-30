import type { GraphState } from "@/features/sync/graph-store";
import type { SyncClient } from "@/features/sync/sync-client";
import { useSyncClient } from "@/features/sync/sync-provider";
import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type {
  AddBranchRequest,
  DropRequest,
  ForkRequest,
  MoveThreadRequest,
  SideQuestRequest,
  SplitRequest,
} from "@pi-canopy/shared/threads/thread-requests";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import { SplitRequestSchema } from "@pi-canopy/shared/threads/thread-requests";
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

/**
 * PATCH /threads/:id { mode: "build" }: a quiet session goes on in a worktree of its own, with its
 * conversation. The server refuses while a turn or background work runs.
 */
export function useMoveToWorktree() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["moveToWorktree"],
    mutationFn: ({ threadId, requestId }: { threadId: string } & WithRequestId) =>
      contractRequest("patchThread", {
        params: { id: threadId },
        body: { mode: "build" },
        requestId,
      }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
        queryClient.invalidateQueries({ queryKey: ["tracker"] }),
      ]),
    onError: failed("move the session"),
  });
}

export type ForkInput = Omit<ForkRequest, "requestId"> & WithRequestId;

/** POST /threads/:id/fork. No anchor means the latest entry (W3). */
export function useFork(threadId: string) {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["fork", threadId],
    mutationFn: ({ requestId, ...body }: ForkInput) =>
      contractRequest("fork", { params: { id: threadId }, body, requestId }),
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
      contractRequest("sideQuest", { params: { id: threadId }, body, requestId }),
    onSuccess: invalidate,
    onError: failed("start the side quest"),
  });
}

const ADD_AGENTS_TEXT =
  "Split the work we discussed into agents that can run at the same time: propose them with " +
  "`propose_children`, so I can review them before they start.";

/** Add agents: asks the session to propose a split, which opens the Ready to build card (SP-7). */
export function useAddAgents() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["addAgents"],
    mutationFn: ({ threadId, requestId }: WithRequestId & { readonly threadId: string }) =>
      contractRequest("sendMessage", {
        params: { id: threadId },
        body: { text: ADD_AGENTS_TEXT },
        requestId,
      }),
    onSuccess: invalidate,
    onError: failed("ask for agents"),
  });
}

export type SplitInput = Omit<SplitRequest, "requestId"> & WithRequestId;

const splitKey = (threadId: string) => ["split", threadId] as const;

/** What Retry reuses from a sent split. */
const SplitInputSchema = SplitRequestSchema.pick({ hint: true, execution: true, mode: true });

/**
 * POST /threads/:id/split (W10.4). Only acknowledged: the card shows the split from
 * `ForkGroupView.split`, then the drafts, as the server pushes `thread.forks`.
 */
export function useSplit(threadId: string) {
  return useMutation({
    mutationKey: splitKey(threadId),
    mutationFn: ({ requestId, ...body }: SplitInput) =>
      contractRequest("split", { params: { id: threadId }, body, requestId }),
    onError: failed("split the conversation"),
  });
}

/**
 * The hint, execution and mode of the latest split sent from this thread, for Retry: the group view
 * keeps only the failure. Empty after a reload, when Retry splits without a hint.
 */
export function useLastSplit(threadId: string): Pick<SplitRequest, "hint" | "execution" | "mode"> {
  const sent = useMutationState({
    filters: { mutationKey: splitKey(threadId) },
    select: (mutation) => mutation.state.variables,
  });
  const last = SplitInputSchema.safeParse(sent.at(-1));
  if (!last.success) return {};
  const { hint, execution, mode } = last.data;
  return {
    ...(hint === undefined ? {} : { hint }),
    ...(execution === undefined ? {} : { execution }),
    ...(mode === undefined ? {} : { mode }),
  };
}

export type AddBranchInput = {
  readonly title: string;
  readonly brief: string;
  readonly mode: ThreadMode;
} & WithRequestId &
  Pick<AddBranchRequest, "dependsOn" | "beforeId" | "execution">;

/** POST /threads/:id/branches: a draft branch (FR-7). The dialog shows a refusal itself. */
export function useAddBranch(parentId: string) {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["addBranch", parentId],
    mutationFn: ({ requestId, ...body }: AddBranchInput) =>
      contractRequest("addBranch", { params: { id: parentId }, body, requestId }),
    onSuccess: invalidate,
  });
}

export type MoveNodeInput = Omit<MoveThreadRequest, "requestId"> & {
  readonly threadId: string;
} & WithRequestId;

/** POST /threads/:id/place: a node that has not started moves. The dialog shows a refusal itself. */
export function useMoveNode() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["moveNode"],
    mutationFn: ({ threadId, requestId, ...body }: MoveNodeInput) =>
      contractRequest("moveThread", { params: { id: threadId }, body, requestId }),
    onSuccess: invalidate,
  });
}

const COMPLETE_KEY = ["complete"] as const;

/** POST /threads/:id/complete without a summary: starts the branch's completion turn (W6). */
/** Stop following a completion after this long; the toast has long gone by then. */
const FOLLOW_COMPLETION_MS = 15 * 60_000;

/**
 * Shows "Completing …" and replaces it when the branch settles: "… is done", the failure, or
 * nothing when it was dropped or deleted meanwhile. Follows the root's graph topic, which the
 * server pushes every status change to. A fresh subscription starts empty (the last release
 * deletes the store), so the first state read is never stale.
 */
function followCompletion(
  client: SyncClient,
  { threadId, rootId, title }: { threadId: string; rootId: string; title: string },
): void {
  const id = `complete:${threadId}`;
  toast(`Completing “${title}”`, { id, description: "The branch is writing its summary." });
  const { graph, release } = client.subscribeGraph(rootId);
  let stopped = false;
  const stop = () => {
    stopped = true;
    unsubscribe();
    clearTimeout(timer);
    release();
  };
  const check = (state: GraphState) => {
    if (stopped) return;
    const node = state.nodes.get(threadId);
    if (node === undefined) {
      if (state.loaded) {
        toast.dismiss(id);
        stop();
      }
      return;
    }
    switch (node.status.kind) {
      case "done":
        toast.success(`“${title}” is done`, {
          id,
          description: "Its summary is on the fork card.",
        });
        return stop();
      case "failed":
        toast.error(`Couldn't complete “${title}”`, { id, description: node.status.reason });
        return stop();
      case "dropped":
      case "archived":
        toast.dismiss(id);
        return stop();
      default:
        return;
    }
  };
  const unsubscribe = graph.store.subscribe(check);
  const timer = setTimeout(stop, FOLLOW_COMPLETION_MS);
  check(graph.store.getState());
}

export function useCompleteBranch() {
  const invalidate = useInvalidateThreads();
  const client = useSyncClient();
  return useMutation({
    mutationKey: COMPLETE_KEY,
    mutationFn: ({ threadId }: { threadId: string; rootId: string; title: string }) =>
      contractRequest("complete", { params: { id: threadId }, body: {} }),
    onSuccess: (_data, variables) => {
      followCompletion(client, variables);
      return invalidate();
    },
    onError: failed("complete the branch"),
  });
}

/** Thread ids whose request under `mutationKey` is in flight, across every button that sends it. */
function usePendingThreadIds(mutationKey: readonly string[]): ReadonlySet<string> {
  const ids = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: (mutation) => {
      const variables: unknown = mutation.state.variables;
      return typeof variables === "object" && variables !== null && "threadId" in variables
        ? String(variables.threadId)
        : "";
    },
  });
  return new Set(ids);
}

/** Branch ids whose Complete request is in flight, across every Complete button. */
export function useCompletingIds(): ReadonlySet<string> {
  return usePendingThreadIds(COMPLETE_KEY);
}

const REOPEN_KEY = ["reopen"] as const;

/** POST /threads/:id/reopen: a Done branch becomes active again, and its group reopens (W10.5). */
export function useReopenBranch() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: REOPEN_KEY,
    mutationFn: ({ threadId, requestId }: { threadId: string } & WithRequestId) =>
      contractRequest("reopen", { params: { id: threadId }, body: {}, requestId }),
    onSuccess: invalidate,
    onError: failed("reopen the branch"),
  });
}

/** Branch ids whose Reopen request is in flight. */
export function useReopeningIds(): ReadonlySet<string> {
  return usePendingThreadIds(REOPEN_KEY);
}

/**
 * POST /forks/:groupId/pull ("Pull N completed now", W10.5): every Done branch summary the parent
 * has not pulled yet arrives as a pulled-summary entry, without a reply.
 */
export function usePullForkGroup() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["pullForkGroup"],
    mutationFn: ({ groupId, requestId }: { groupId: string } & WithRequestId) =>
      contractRequest("pullForkGroup", { params: { groupId }, body: {}, requestId }),
    onSuccess: invalidate,
    onError: failed("pull the completed branches"),
  });
}

export type DropInput = Omit<DropRequest, "requestId"> & {
  readonly threadId: string;
} & WithRequestId;

/** POST /threads/:id/drop: the branch becomes Dropped and its run is aborted (W6, FR-22). */
export function useDropBranch() {
  const invalidate = useInvalidateThreads();
  return useMutation({
    mutationKey: ["drop"],
    mutationFn: ({ threadId, requestId, ...body }: DropInput) =>
      contractRequest("drop", { params: { id: threadId }, body, requestId }),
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
      contractRequest("cancelFork", { params: { groupId }, body: {}, requestId }),
    onSuccess: invalidate,
    onError: failed("cancel the fork"),
  });
}
