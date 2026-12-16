import { contractRequest } from "@/lib/api/client";
import type { UpdateStatus } from "@pi-canopy/shared/contract/devices/server-update";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { isUpdateInFlight } from "./update-labels";

export const updateQueryKey = ["server", "update"] as const;

/** Poll fast while the restart is near, so the tab reloads soon after the new server answers. */
const IN_FLIGHT_POLL_MS = 1_000;
const OPEN_POLL_MS = 5_000;

/**
 * `GET /server/update`, polled while the menu is open or while an update builds or restarts. A
 * failed fetch keeps the last data, so a restart reads as "Restarting…" while the server is down.
 */
export function useUpdateStatus({ open }: { open: boolean }) {
  return useQuery({
    queryKey: updateQueryKey,
    queryFn: ({ signal }) => contractRequest("updateStatus", { signal }),
    enabled: (query) => open || isUpdateInFlight(query.state.data),
    refetchInterval: (query) => {
      if (isUpdateInFlight(query.state.data)) return IN_FLIGHT_POLL_MS;
      return open ? OPEN_POLL_MS : false;
    },
    retry: false,
  });
}

/** `POST /server/update`; its answer (`building`) replaces the cached status. */
export function useStartUpdate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) => contractRequest("startUpdate", { body: {}, requestId }),
    onSuccess: (status) => queryClient.setQueryData(updateQueryKey, status),
  });
}

/**
 * Calls `reload` once the server runs the sha an update built: the status showed `building` or
 * `restarting` for a target, and now `running` equals it. A `failed` status forgets the target.
 */
export function useReloadOnSwap(status: UpdateStatus | undefined, reload: () => void) {
  const target = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (status?.available !== true) return;
    if (status.state === "building" || status.state === "restarting") {
      target.current = status.target;
      return;
    }
    if (status.state === "failed") {
      target.current = undefined;
      return;
    }
    if (target.current !== undefined && status.running === target.current) {
      target.current = undefined;
      reload();
    }
  }, [status, reload]);
}
