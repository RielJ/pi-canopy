import { contractRequest } from "@/lib/api/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

const savedSessionsKey = (projectId: string) => ["savedSessions", projectId] as const;

/**
 * The sessions the harness saved itself, newest first. Always refetched on mount: a pi in a
 * terminal writes there without telling canopy.
 */
export function useSavedSessions(projectId: string) {
  return useQuery({
    queryKey: savedSessionsKey(projectId),
    queryFn: ({ signal }) =>
      contractRequest("listSavedSessions", { params: { id: projectId }, signal }),
    select: (response) => response.sessions,
    staleTime: 0,
  });
}

/** Makes a session that goes on with a saved one, or answers with the one that already does. */
export function useResumeSession(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (savedId: string) =>
      contractRequest("resumeSession", { params: { id: projectId }, body: { savedId } }),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: savedSessionsKey(projectId) }),
        queryClient.invalidateQueries({ queryKey: ["threads"] }),
        queryClient.invalidateQueries({ queryKey: ["roots"] }),
        queryClient.invalidateQueries({ queryKey: ["tracker"] }),
      ]),
  });
}
