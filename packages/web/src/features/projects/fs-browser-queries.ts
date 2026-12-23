import { contractRequest } from "@/lib/api/client";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export const fsBrowseKey = (path: string | null) => ["fs", "browse", path] as const;

/** Child folders of `path`; `null` lists the browse roots (FR-P10). */
export function useBrowseFs(path: string | null, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: fsBrowseKey(path),
    queryFn: ({ signal }) =>
      contractRequest("browseFs", { query: path === null ? {} : { path }, signal }),
    enabled,
    // Keep the last listing while the next folder loads, so the list doesn't flash empty.
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 10_000,
  });
}

/** Folders under the browse roots that match `text`, best first; `null` asks nothing. */
export function useSearchFs(text: string | null) {
  return useQuery({
    queryKey: ["fs", "search", text],
    queryFn: ({ signal }) => contractRequest("searchFs", { query: { text: text ?? "" }, signal }),
    enabled: text !== null,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 10_000,
  });
}

/** `git init -b main` in an empty or missing folder (F1 step 2). */
export function useGitInit() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (path: string) => contractRequest("gitInit", { body: { path } }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["fs"] }),
  });
}
