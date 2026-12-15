import { apiRequest } from "@/lib/api/client";
import type { AnswerCardRequest, CardId } from "@pi-canopy/shared/engine/cards";
import type { ModelRef, ThinkingLevel } from "@pi-canopy/shared/threads/run-settings";
import type { TerminalTab } from "@pi-canopy/shared/terminal/terminal-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export const terminalTabsKey = (projectId: string) => ["terminalTabs", projectId] as const;

/** pi's command and model lists change only when extensions or logins do. */
const LIST_STALE_MS = 5 * 60_000;

/** The project's open Terminal tabs, oldest first. */
export function useTerminalTabs(projectId: string) {
  return useQuery({
    queryKey: terminalTabsKey(projectId),
    queryFn: ({ signal }) =>
      apiRequest("listTerminalTabs", { params: { id: projectId }, signal }).then(
        (response) => response.tabs,
      ),
  });
}

export const terminalHistoryKey = (projectId: string) => ["terminalHistory", projectId] as const;

/** What a new tab starts from: nothing, a History file to resume, or a copy of one (`fork`). */
export type NewTab = { resumeFile?: string; fork?: boolean };

/** Opens a tab on a new pi session in the project's checkout, or on a History file. */
export function useCreateTerminalTab(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ resumeFile, fork = false }: NewTab = {}) =>
      apiRequest("createTerminalTab", {
        params: { id: projectId },
        body: { fork, ...(resumeFile === undefined ? {} : { resumeFile }) },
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
 * The sessions in pi's folder for the project's checkout, newest first. Loads on `enabled` and
 * again each time History opens: a `pi` in a terminal writes there without telling canopy.
 */
export function useTerminalHistory(projectId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: terminalHistoryKey(projectId),
    queryFn: ({ signal }) =>
      apiRequest("terminalHistory", { params: { id: projectId }, signal }).then(
        (response) => response.entries,
      ),
    enabled,
    staleTime: 0,
  });
}

/** The `/` list for a tab: pi's commands, then the TUI built-ins. Loads on `enabled`. */
export function useTerminalCommands(tabId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: ["terminalCommands", tabId],
    queryFn: ({ signal }) =>
      apiRequest("terminalCommands", { params: { tabId }, signal }).then(
        (response) => response.commands,
      ),
    enabled,
    staleTime: LIST_STALE_MS,
  });
}

/** The models a tab can switch to, with their thinking levels. Loads on `enabled`. */
export function useTerminalModels(tabId: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: ["terminalModels", tabId],
    queryFn: ({ signal }) =>
      apiRequest("terminalModels", { params: { tabId }, signal }).then(
        (response) => response.models,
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
      apiRequest("setTerminalModel", { params: { tabId }, body: { model } }),
    onSuccess: storeTab,
  });
}

export function useSetTerminalThinking(projectId: string, tabId: string) {
  const storeTab = useStoreTab(projectId);
  return useMutation({
    mutationFn: (level: ThinkingLevel) =>
      apiRequest("setTerminalThinking", { params: { tabId }, body: { level } }),
    onSuccess: storeTab,
  });
}

/** `/compact`: compacts the tab's context; the transcript shows the compaction when done. */
export function useCompactTerminal(tabId: string) {
  return useMutation({
    mutationKey: ["compactTerminal", tabId],
    mutationFn: () => apiRequest("compactTerminal", { params: { tabId }, body: {} }),
  });
}

/** Answers a card. The tab's view drops it once the server stored the answer. */
export function useAnswerCard(cardId: CardId) {
  return useMutation({
    mutationKey: ["answerCard", cardId],
    mutationFn: (answer: AnswerCardRequest["answer"]) =>
      apiRequest("answerCard", { params: { cardId }, body: { answer } }),
  });
}

/** Closes the session and the tab; its session file stays in History. */
export function useCloseTerminalTab(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tabId: string) => apiRequest("closeTerminalTab", { params: { tabId }, body: {} }),
    onSuccess: (_ack, tabId) => {
      queryClient.setQueryData<TerminalTab[]>(terminalTabsKey(projectId), (tabs) =>
        tabs?.filter((tab) => tab.id !== tabId),
      );
      void queryClient.invalidateQueries({ queryKey: terminalHistoryKey(projectId) });
    },
  });
}
