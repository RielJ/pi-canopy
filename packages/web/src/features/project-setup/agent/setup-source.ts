import type { ChatSource } from "@/features/chat/chat-source";
import { projectSetupKey } from "@/features/settings/queries";
import { useThreadSync } from "@/features/sync/sync-provider";
import type { ThreadState, ThreadSync } from "@/features/sync/thread-store";
import { contractRequest } from "@/lib/api/client";
import { setupThreadId } from "@pi-canopy/shared/project-setup/project-setup";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";

/** The setup agent as a chat source: the first send starts it (PS-1a). */
function setupChatSource(projectId: string): ChatSource {
  const params = { id: projectId };
  return {
    id: setupThreadId(projectId),
    send: ({ text, images, requestId, whenBusy }) =>
      contractRequest("sendSetupMessage", {
        params,
        body: {
          text,
          images: [...images],
          ...(whenBusy === undefined ? {} : { whenBusy }),
        },
        requestId,
      }),
    abort: () => contractRequest("abortSetupAgent", { params, body: {} }),
  };
}

/** How many proposals the agent has made, as its transcript shows them. */
const proposedIn = ({ rows }: ThreadState): number =>
  rows
    // The live row too: a proposal shows while the agent is still working.
    .flatMap((row) => (row.kind === "assistant" || row.kind === "live" ? row.parts : []))
    .filter(
      (part) => part.type === "toolCall" && part.name === "propose_setup" && part.status === "done",
    ).length;

export type SetupAgent = {
  readonly source: ChatSource;
  readonly sync: ThreadSync;
  readonly running: boolean;
};

/** Follows the project's setup agent, and reads the setup again after each proposal it makes. */
export function useSetupAgent(projectId: string): SetupAgent {
  const queryClient = useQueryClient();
  const source = useMemo(() => setupChatSource(projectId), [projectId]);
  const sync = useThreadSync(source.id);
  const running = useStore(sync.store, (state) => state.composer?.running === true);
  const proposed = useStore(sync.store, proposedIn);
  useEffect(() => {
    if (proposed === 0) return;
    void queryClient.invalidateQueries({ queryKey: projectSetupKey(projectId), exact: true });
  }, [proposed, projectId, queryClient]);
  return { source, sync, running };
}
