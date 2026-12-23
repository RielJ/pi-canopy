import { contractRequest } from "@/lib/api/client";
import { useRequestId } from "@/lib/use-request-id";
import type { ReviewDraft } from "@pi-canopy/shared/review/review";
import type { DraftReviewComment } from "@pi-canopy/shared/review/review-comment";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

type Comments = readonly DraftReviewComment[];

const draftKey = (threadId: string) => ["reviewDraft", threadId] as const;

function useDraftQuery(threadId: string) {
  return useQuery({
    queryKey: draftKey(threadId),
    queryFn: ({ signal }) =>
      contractRequest("getReviewDraft", { params: { id: threadId }, signal }),
    // The cache holds what the user just wrote; a refetch in between could bring back less.
    refetchOnWindowFocus: false,
  });
}

/** How many comments wait to be sent. */
export function useDraftCount(threadId: string): number {
  return useDraftQuery(threadId).data?.comments.length ?? 0;
}

/**
 * The comments written on a Changes view and not sent yet (pi-kit RV-5). Core keeps them: every
 * change saves the whole draft, so a reload or another device has it.
 */
export function useReviewDraft(threadId: string) {
  const client = useQueryClient();
  const queryKey = draftKey(threadId);
  const draft = useDraftQuery(threadId);
  const requestIdFor = useRequestId();
  const hasUnsaved = useRef(false);
  // One at a time and in order, so an older draft never lands on a newer one.
  const scope = { id: `review:${threadId}` };

  async function put(comments: Comments) {
    await contractRequest("putReviewDraft", {
      params: { id: threadId },
      body: { comments: [...comments] },
    });
    if (client.getQueryData<ReviewDraft>(queryKey)?.comments === comments) {
      hasUnsaved.current = false;
    }
  }
  const save = useMutation({ scope, mutationFn: put });
  const send = useMutation({
    scope,
    mutationFn: async (comments: Comments) => {
      // Not when it is saved: after an answer that got lost, that would bring back a sent draft.
      if (hasUnsaved.current) await put(comments);
      return contractRequest("sendReview", {
        params: { id: threadId },
        body: {},
        requestId: requestIdFor(comments),
      });
    },
    onSuccess: () => {
      save.reset();
      client.setQueryData<ReviewDraft>(queryKey, { comments: [], updatedAt: null });
    },
  });

  async function change(update: (comments: Comments) => Comments) {
    await client.cancelQueries({ queryKey });
    const before = client.getQueryData<ReviewDraft>(queryKey);
    if (before === undefined) return;
    const comments = [...update(before.comments)];
    hasUnsaved.current = true;
    client.setQueryData<ReviewDraft>(queryKey, { comments, updatedAt: Date.now() });
    save.mutate(comments);
  }

  return {
    /** Undefined until the saved draft is here; nothing can be added before that. */
    comments: draft.data?.comments,
    loadError: draft.data === undefined ? draft.error : null,
    save,
    send,
    add: (comment: DraftReviewComment) => change((all) => [...all, comment]),
    edit: (id: string, patch: Partial<Pick<DraftReviewComment, "text" | "targetThreadId">>) =>
      change((all) => all.map((each) => (each.id === id ? { ...each, ...patch } : each))),
    remove: (id: string) => change((all) => all.filter((each) => each.id !== id)),
    discard: () => change(() => []),
  };
}

export type ReviewDraftState = ReturnType<typeof useReviewDraft>;
