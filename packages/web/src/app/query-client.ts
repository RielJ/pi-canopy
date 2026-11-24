import { markSignedOut } from "@/features/auth/session";
import { isClientError, isUnauthorizedError } from "@/lib/api/errors";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

/**
 * One place handles a 401 from any query or mutation: forget the session so the app shows the
 * pair screen (spec §8). 4xx failures are not retried; they will not succeed on a second try.
 */
export function createAppQueryClient(): QueryClient {
  const onError = (error: unknown) => {
    if (isUnauthorizedError(error)) markSignedOut(queryClient);
  };
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        retry: (failureCount, error) => failureCount < 2 && !isClientError(error),
      },
    },
  });
  return queryClient;
}
