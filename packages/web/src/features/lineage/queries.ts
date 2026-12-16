import { apiRequest, contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { z } from "zod";

/**
 * POST /threads/:id/pull (W10.2): add a Done thread's summary to this one without a reply. The
 * thread list carries `pulledFrom`, so it refetches and the prompt goes away.
 */
export function usePullSummary(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["pull", threadId],
    mutationFn: ({ fromThreadId, requestId }: { fromThreadId: string; requestId: string }) =>
      apiRequest("pull", { params: { id: threadId }, body: { fromThreadId }, requestId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
    onError: (error) =>
      toast.error("Couldn't pull the summary", { description: errorMessage(error) }),
  });
}

/**
 * PATCH /threads/:id `dependsOn` (FR-11). The server refuses a cycle with a 400 the panel shows
 * inline; the new edges arrive on the graph topic.
 */
export function usePatchDependsOn(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ["dependsOn", threadId],
    mutationFn: ({ dependsOn, requestId }: { dependsOn: string[]; requestId: string }) =>
      contractRequest("patchThread", { params: { id: threadId }, body: { dependsOn }, requestId }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["threads"] }),
  });
}

const DismissedSchema = z.array(z.string());

function dismissedKey(threadId: string): string {
  return `pi-canopy:pull-dismissed:${threadId}`;
}

function readDismissed(threadId: string): string[] {
  try {
    const parsed = DismissedSchema.safeParse(
      JSON.parse(localStorage.getItem(dismissedKey(threadId)) ?? "[]"),
    );
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/** The Pull prompts this browser dismissed for `threadId` (W10.2), kept in localStorage. */
export function useDismissedPulls(threadId: string) {
  const [dismissed, setDismissed] = useState(() => readDismissed(threadId));
  const dismiss = (fromThreadId: string) => {
    const next = [...new Set([...readDismissed(threadId), fromThreadId])];
    try {
      localStorage.setItem(dismissedKey(threadId), JSON.stringify(next));
    } catch {
      // Storage full or blocked: the prompt stays hidden until the panel remounts.
    }
    setDismissed(next);
  };
  return { dismissed, dismiss };
}
