import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { contractRequest } from "@/lib/api/client";
import {
  listDeviceSessions,
  revokeDeviceSession,
  revokeOtherDeviceSessions,
} from "./device-sessions-api";

/** Not under `["auth", …]`, so `markSignedOut` drops it with the other signed-in data. */
export const deviceSessionsKey = ["device-sessions"] as const;

export function useDeviceSessions() {
  return useQuery({
    queryKey: deviceSessionsKey,
    queryFn: ({ signal }) => listDeviceSessions(signal),
  });
}

/** Whether this browser runs on the machine canopy runs on, and whether it may open shells. */
export function useThisDevice({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    enabled,
    queryKey: ["this-device"] as const,
    queryFn: ({ signal }) => contractRequest("thisDevice", { signal }),
  });
}

/** How many shells each device shows now, by session id. */
export function useShellsByDevice() {
  return useQuery({
    queryKey: ["shells-by-device"] as const,
    queryFn: async ({ signal }) => (await contractRequest("shellsByDevice", { signal })).counts,
    refetchInterval: 5_000,
  });
}

/** Allows or stops shells on one other device, then refetches the list. */
export function useSetDeviceShells() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, allowed }: { id: string; allowed: boolean }) =>
      contractRequest("setDeviceShells", { params: { id }, body: { allowed } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: deviceSessionsKey }),
  });
}

/** Revokes one other device's session, then refetches the list. */
export function useRevokeDeviceSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => revokeDeviceSession(token),
    onSettled: () => queryClient.invalidateQueries({ queryKey: deviceSessionsKey }),
  });
}

/** Signs out every device but this one, then refetches the list. */
export function useRevokeOtherDeviceSessions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => revokeOtherDeviceSessions(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: deviceSessionsKey }),
  });
}
