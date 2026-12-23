import { projectExtensionsKey, projectFitKey, projectsKey } from "@/features/settings/queries";
import { projectSkillsQueryKey } from "@/features/skills/queries";
import { contractRequest } from "@/lib/api/client";
import type {
  InstallKind,
  InstallRequest,
  InstallTarget,
} from "@pi-canopy/shared/installs/install";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

/** Catalog answers are cached on the server too (FR-3); a minute here saves re-typing round trips. */
const CATALOG_STALE_MS = 60_000;

/** FR-1: skills.sh search. `enabled` is false while the text is too short or is a pasted source. */
export function useSkillCatalog(q: string, enabled: boolean) {
  return useQuery({
    queryKey: ["catalog", "skills", q],
    queryFn: ({ signal }) => contractRequest("searchSkillCatalog", { query: { q }, signal }),
    enabled,
    staleTime: CATALOG_STALE_MS,
    placeholderData: keepPreviousData,
    // A down catalog answers 502 at once; the inline error says so and paste still works (§7).
    retry: false,
  });
}

/** FR-4: npm `keywords:pi-package` search; an empty `q` lists the most downloaded. */
export function usePackageCatalog(q: string, enabled: boolean) {
  return useQuery({
    queryKey: ["catalog", "packages", q],
    queryFn: ({ signal }) => contractRequest("searchPackageCatalog", { query: { q }, signal }),
    enabled,
    staleTime: CATALOG_STALE_MS,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/**
 * Stages `source` and returns its preview (FR-8, FR-9). Every call stages afresh with a new
 * `requestId`: Retry after a failure must not replay a preview whose staged folder is gone.
 */
export function usePreviewInstall() {
  return useMutation({
    mutationFn: (input: { kind: InstallKind; source: string; target: InstallTarget }) =>
      contractRequest("previewInstall", { body: input }),
  });
}

/** The install body without `requestId`, plus the idempotency key for this submission. */
export interface InstallInput {
  body: Omit<InstallRequest, "requestId">;
  requestId: string;
}

/** Installs a staged preview; on success the Skills and Extensions lists refetch so the rows appear. */
export function useInstall(target: InstallTarget) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, requestId }: InstallInput) =>
      contractRequest("install", { body, requestId }),
    onSuccess: () => {
      if (target.scope === "project") {
        return Promise.all([
          queryClient.invalidateQueries({ queryKey: projectSkillsQueryKey(target.projectId) }),
          queryClient.invalidateQueries({ queryKey: projectExtensionsKey(target.projectId) }),
          queryClient.invalidateQueries({ queryKey: projectFitKey(target.projectId) }),
        ]);
      }
      // A global install shows up in every project's lists.
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projectSkills"] }),
        queryClient.invalidateQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === projectsKey[0] &&
            (queryKey[2] === "extensions" || queryKey[2] === "fit"),
        }),
      ]);
    },
  });
}
