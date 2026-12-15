import { apiRequest } from "@/lib/api/client";
import type { TerminalTab } from "@pi-canopy/shared/terminal/terminal-api";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export const terminalTabsKey = (projectId: string) => ["terminalTabs", projectId] as const;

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

/** Opens a tab on a new pi session in the project's checkout. */
export function useCreateTerminalTab(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest("createTerminalTab", { params: { id: projectId }, body: { fork: false } }),
    onSuccess: (tab) => {
      queryClient.setQueryData<TerminalTab[]>(terminalTabsKey(projectId), (tabs) => [
        ...(tabs ?? []).filter((existing) => existing.id !== tab.id),
        tab,
      ]);
    },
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
    },
  });
}
