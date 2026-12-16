import { contractRequest } from "@/lib/api/client";
import type { CardAnswer, CardId } from "@pi-canopy/shared/contract/cards/cards";
import type { TerminalTab } from "@pi-canopy/shared/contract/terminal/terminal-tab";
import type { ModelRef } from "@pi-canopy/shared/contract/threads/thread-requests";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export const terminalTabsKey = (projectId: string) => ["terminalTabs", projectId] as const;

/** The harness's command list changes only when its extensions do. */
const LIST_STALE_MS = 5 * 60_000;

/** The project's open Terminal tabs, oldest first. */
export function useTerminalTabs(projectId: string) {
  return useQuery({
    queryKey: terminalTabsKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("listTerminalTabs", { params: { id: projectId }, signal }).then(
        (response) => response.tabs,
      ),
  });
}

export const terminalHistoryKey = (projectId: string) => ["terminalHistory", projectId] as const;

/** What a new tab starts from: nothing, a History entry to resume, or a copy of one (`fork`). */
export type NewTab = { resumeId?: string; fork?: boolean };

/** Opens a tab on a new session in the project's checkout, or on a History entry. */
export function useCreateTerminalTab(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ resumeId, fork = false }: NewTab = {}) =>
      contractRequest("createTerminalTab", {
        params: { id: projectId },
        body: { fork, ...(resumeId === undefined ? {} : { resumeId }) },
      }),
    onSuccess: (tab) => {
      queryClient.setQueryData<TerminalTab[]>(terminalTabsKey(projectId), (tabs) => [
        ...(tabs ?? []).filter((existing) => existing.id !== tab.id),
        tab,
      ]);
      void queryClient.invalidateQueries({ queryKey: terminalHistoryKey(projectId) });
    },
  });
}

/**
 * The project's saved sessions, newest first. Loads on `enabled` and again each time History
 * opens: a harness run in a terminal writes there without telling canopy.
 */
export function useTerminalHistory(projectId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: terminalHistoryKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("terminalHistory", { params: { id: projectId }, signal }).then(
        (response) => response.entries,
      ),
    enabled,
    staleTime: 0,
  });
}

/** The `/` list for a tab: the harness's commands, then the built-ins. Loads on `enabled`. */
export function useTerminalCommands(tabId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: ["terminalCommands", tabId],
    queryFn: ({ signal }) =>
      contractRequest("terminalCommands", { params: { tabId }, signal }).then(
        (response) => response.commands,
      ),
    enabled,
    staleTime: LIST_STALE_MS,
  });
}

function useStoreTab(projectId: string) {
  const queryClient = useQueryClient();
  return (tab: TerminalTab) =>
    queryClient.setQueryData<TerminalTab[]>(terminalTabsKey(projectId), (tabs) =>
      tabs?.map((existing) => (existing.id === tab.id ? tab : existing)),
    );
}

/** Switches a tab's model; the tab comes back with the thinking level clamped to it. */
export function useSetTerminalModel(projectId: string, tabId: string) {
  const storeTab = useStoreTab(projectId);
  return useMutation({
    mutationFn: (model: ModelRef) =>
      contractRequest("setTerminalModel", { params: { tabId }, body: { model } }),
    onSuccess: storeTab,
  });
}

export function useSetTerminalThinking(projectId: string, tabId: string) {
  const storeTab = useStoreTab(projectId);
  return useMutation({
    mutationFn: (level: string) =>
      contractRequest("setTerminalThinking", { params: { tabId }, body: { level } }),
    onSuccess: storeTab,
  });
}

/** `/compact`: compacts the tab's context; the transcript shows the compaction when done. */
export function useCompactTerminal(tabId: string) {
  return useMutation({
    mutationKey: ["compactTerminal", tabId],
    mutationFn: () => contractRequest("compactTerminal", { params: { tabId }, body: {} }),
  });
}

/**
 * Answers a card. The tab's view drops it once the server stored the answer. The reply is
 * `{ answer, delivery }`: the web needs neither, the card leaves through `thread.cards`.
 */
export function useAnswerCard(cardId: CardId) {
  return useMutation({
    mutationKey: ["answerCard", cardId],
    mutationFn: (answer: CardAnswer) =>
      contractRequest("answerCard", { params: { cardId }, body: { answer } }),
  });
}

/** Closes the session and the tab; its session stays in History. */
export function useCloseTerminalTab(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tabId: string) =>
      contractRequest("closeTerminalTab", { params: { tabId }, body: {} }),
    onSuccess: (_ack, tabId) => {
      queryClient.setQueryData<TerminalTab[]>(terminalTabsKey(projectId), (tabs) =>
        tabs?.filter((tab) => tab.id !== tabId),
      );
      void queryClient.invalidateQueries({ queryKey: terminalHistoryKey(projectId) });
    },
  });
}
