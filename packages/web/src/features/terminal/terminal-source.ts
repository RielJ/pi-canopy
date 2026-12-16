import type { ChatSource } from "@/features/chat/chat-source";
import { contractRequest } from "@/lib/api/client";
import type { TerminalSendMode } from "@pi-canopy/shared/contract/terminal/terminal-requests";
import type { TerminalTabId } from "@pi-canopy/shared/contract/terminal/terminal-tab";
import { terminalThreadId } from "@pi-canopy/shared/contract/terminal/terminal-tab";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { terminalTabsKey } from "./queries";

/**
 * A Terminal tab as a chat source: the transcript follows `terminal:<tabId>`, a send goes to
 * pi as a prompt, or as a steer or follow-up while a run is going. The composer's "interrupt"
 * stops the run, then prompts.
 */
export function terminalChatSource({
  tabId,
  onSent,
}: {
  tabId: TerminalTabId;
  /** After a send succeeds (the tab list refetch: the first message names the tab). */
  onSent?: () => void;
}): ChatSource {
  const abort = () =>
    contractRequest("abortTerminal", { params: { tabId }, body: {} }).then(() => undefined);
  const post = (mode: TerminalSendMode, input: Parameters<ChatSource["send"]>[0]) =>
    contractRequest("sendTerminal", {
      params: { tabId },
      body: { mode, text: input.text, images: [...input.images] },
      requestId: input.requestId,
    });
  return {
    id: terminalThreadId(tabId),
    send: async (input) => {
      if (input.whenBusy === "interrupt") await abort();
      const mode: TerminalSendMode =
        input.whenBusy === "steer" || input.whenBusy === "followUp" ? input.whenBusy : "prompt";
      const result = await post(mode, input);
      onSent?.();
      return result;
    },
    abort,
  };
}

export function useTerminalChatSource({
  projectId,
  tabId,
}: {
  projectId: string;
  tabId: TerminalTabId;
}): ChatSource {
  const queryClient = useQueryClient();
  return useMemo(
    () =>
      terminalChatSource({
        tabId,
        onSent: () => void queryClient.invalidateQueries({ queryKey: terminalTabsKey(projectId) }),
      }),
    [tabId, projectId, queryClient],
  );
}
