import { contractRequest } from "@/lib/api/client";
import type {
  ApplyUpdateRequest,
  AvailableUpdate,
  CheckUpdatesResponse,
  InstallKind,
  InstallRef,
  InstallTarget,
  UninstallRequest,
} from "@pi-canopy/shared/installs/install";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { noteToolsNeedRestart } from "../restart/restart-store";
import { refKey } from "./install-ref";

/**
 * Refetches what an update or uninstall changes: every skills and extensions list (a global item
 * shows in every project) and the settings files (an uninstall drops the item's switch).
 */
export function invalidateInstalledLists(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["projectSkills"] }),
    queryClient.invalidateQueries({
      predicate: ({ queryKey }) =>
        (queryKey[0] === "projects" &&
          (queryKey[2] === "extensions" || queryKey[2] === "fit" || queryKey[2] === "settings")) ||
        (queryKey[0] === "settings" && queryKey[1] === "global"),
    }),
  ]);
}

/** A request body with the idempotency key from `useRequestId` (a plain string). */
type WithRequestId<T extends { requestId: unknown }> = Omit<T, "requestId"> & {
  requestId: string;
};

/** FR-27, FR-28: removes a canopy-installed skill or package from its scope. */
export function useUninstall() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, ...body }: WithRequestId<UninstallRequest>) =>
      contractRequest("uninstall", { body, requestId }),
    onSuccess: async ({ toolsNeedRestart }) => {
      noteToolsNeedRestart(toolsNeedRestart);
      await invalidateInstalledLists(queryClient);
    },
  });
}

/** What one Check for updates click found, keyed by {@link refKey}. */
export interface UpdateCheck {
  updates: ReadonlyMap<string, AvailableUpdate>;
  failed: CheckUpdatesResponse["failed"];
}

/**
 * FR-25: checks every scope a section lists (the Project tab lists global items too), only when
 * called. One request per scope, in parallel.
 */
export function useCheckUpdates(kind: InstallKind) {
  return useMutation({
    mutationFn: async (targets: readonly InstallTarget[]): Promise<UpdateCheck> => {
      const results = await Promise.all(
        targets.map(async (target) => ({
          target,
          response: await contractRequest("checkInstallUpdates", {
            body: { kind, target },
          }),
        })),
      );
      const updates = new Map<string, AvailableUpdate>();
      const failed: UpdateCheck["failed"] = [];
      for (const { target, response } of results) {
        for (const update of response.updates) updates.set(refKey(update.ref, target), update);
        failed.push(...response.failed);
      }
      return { updates, failed };
    },
  });
}

/**
 * FR-26: stages the update on the server and returns its diff, while the dialog is open. Nothing
 * changes until applied. A closed dialog drops it, so opening again stages a fresh one.
 */
export function useUpdatePreview(ref: InstallRef, target: InstallTarget) {
  return useQuery({
    queryKey: ["installUpdatePreview", refKey(ref, target)],
    queryFn: ({ signal }) =>
      contractRequest("previewInstallUpdate", { body: { ref, target }, signal }),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  });
}

/** FR-26: swaps the staged update in. The item's switch keeps its state. */
export function useApplyUpdate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, ...body }: WithRequestId<ApplyUpdateRequest>) =>
      contractRequest("applyInstallUpdate", { body, requestId }),
    onSuccess: async ({ toolsNeedRestart }) => {
      noteToolsNeedRestart(toolsNeedRestart);
      await invalidateInstalledLists(queryClient);
    },
  });
}
