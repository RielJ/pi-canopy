import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { getPinStatus, getSession, type Session, signInWithTailscale } from "./auth-api";

export const sessionQueryKey = ["auth", "session"] as const;

export function useSession() {
  return useQuery({
    queryKey: sessionQueryKey,
    queryFn: ({ signal }) => getSession(signal),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/**
 * With no session, try signing in through Tailscale once per visit to the pair screen. On success
 * the session query is refetched, so `AuthGate` lets the app in.
 */
export function useTailscaleSignIn({ enabled }: { enabled: boolean }) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: [...sessionQueryKey, "tailscale"],
    queryFn: async ({ signal }) => {
      const result = await signInWithTailscale(signal);
      if (result.kind === "signed-in") {
        await queryClient.invalidateQueries({ queryKey: sessionQueryKey, exact: true });
      }
      return result;
    },
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** With no session, ask once per visit whether this browser can sign in with the PIN. */
export function usePinStatus({ enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: [...sessionQueryKey, "pin"],
    queryFn: ({ signal }) => getPinStatus(signal),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

export function setSession(queryClient: QueryClient, session: Session): void {
  queryClient.setQueryData(sessionQueryKey, session);
}

/**
 * Called on any 401 from `/api/*`: forget the session so `AuthGate` shows the pair screen, and
 * drop cached API data that belonged to it.
 */
export function markSignedOut(queryClient: QueryClient): void {
  queryClient.setQueryData(sessionQueryKey, null);
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== sessionQueryKey[0] });
}
