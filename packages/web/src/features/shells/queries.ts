import { contractRequest } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/errors";
import type { Shell, ShellId } from "@pi-canopy/shared/shells/shell";
import {
  type QueryClient,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";

/** A shell's name follows the command it runs, which no event announces. */
const REFRESH_MS = 4_000;

const shellsKey = (projectId: string) => ["shells", projectId] as const;

/** The project's shells, oldest first. Asks again on a timer only while there are any. */
export const projectShellsQuery = (projectId: string) =>
  queryOptions({
    queryKey: shellsKey(projectId),
    queryFn: async ({ signal }) =>
      (await contractRequest("projectShells", { params: { id: projectId }, signal })).shells,
    refetchInterval: ({ state }) => ((state.data?.length ?? 0) > 0 ? REFRESH_MS : false),
  });

export function useProjectShells(projectId: string) {
  return useQuery(projectShellsQuery(projectId));
}

/** Changes the cached list at once; a list already on its way is older, so it is dropped. */
async function editShells(
  queryClient: QueryClient,
  projectId: string,
  edit: (shells: readonly Shell[]) => Shell[],
): Promise<void> {
  const queryKey = shellsKey(projectId);
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData<Shell[]>(queryKey, (shells) => edit(shells ?? []));
}

/** The shell is gone from the server: closed, or ended by `exit`. */
export function useForgetShell(projectId: string): (id: ShellId) => Promise<void> {
  const queryClient = useQueryClient();
  return (id) =>
    editShells(queryClient, projectId, (shells) => shells.filter((shell) => shell.id !== id));
}

export function useCreateShell(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ threadId }: { threadId?: string }) =>
      contractRequest("createShell", { params: { id: projectId }, body: { threadId } }),
    onSuccess: (shell) => editShells(queryClient, projectId, (shells) => [...shells, shell]),
    onError: (error) => toast.error("Couldn't open a shell", { description: errorMessage(error) }),
  });
}

export function useRenameShell(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: ShellId; title: string | null }) =>
      contractRequest("renameShell", { params: { shellId: id }, body: { title } }),
    onSuccess: (renamed) =>
      editShells(queryClient, projectId, (shells) =>
        shells.map((shell) => (shell.id === renamed.id ? renamed : shell)),
      ),
    onError: (error) =>
      toast.error("Couldn't rename the shell", { description: errorMessage(error) }),
  });
}

export function useCloseShell(projectId: string) {
  const forget = useForgetShell(projectId);
  return useMutation({
    mutationFn: (id: ShellId) =>
      contractRequest("closeShell", { params: { shellId: id }, body: {} }),
    onSuccess: (_, id) => forget(id),
    onError: (error) =>
      toast.error("Couldn't close the shell", { description: errorMessage(error) }),
  });
}
