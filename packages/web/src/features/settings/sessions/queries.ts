import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
