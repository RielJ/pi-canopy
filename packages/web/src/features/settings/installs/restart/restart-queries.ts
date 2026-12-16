import { contractRequest } from "@/lib/api/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { clearRestartNeeded } from "./restart-store";
import { waitForRestart } from "./wait-for-restart";

/** W7.2: the running threads a restart pauses, and whether a recipe relaunches the server. */
export function useRestartStatus() {
  return useQuery({
    queryKey: ["server", "restart"],
    queryFn: ({ signal }) => contractRequest("restartStatus", { signal }),
    staleTime: 0,
    gcTime: 0,
  });
}

async function serverAnswers() {
  try {
    await contractRequest("restartStatus", {});
    return true;
  } catch {
    return false;
  }
}

/**
 * FR-29, W7.3: asks the server to restart, then polls until it answers again and refetches
 * everything. Pending covers the whole wait, so the dialog shows "Restarting…" until it is back.
 */
export function useRestartServer({ wait = waitForRestart }: { wait?: typeof waitForRestart } = {}) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (requestId: string) => {
      await contractRequest("restartServer", { body: {}, requestId });
      await wait({ probe: serverAnswers });
    },
    onSuccess: async () => {
      clearRestartNeeded();
      await queryClient.invalidateQueries();
    },
  });
}
