/**
 * `GET /server/update` and `POST /server/update`: the ⋯ menu's "build `main` and restart onto it".
 * See `update-service.ts`. POST answers 409 `update_running` while an update builds or restarts,
 * and 409 `update_unavailable` outside a supervised production release.
 */
import { contractRoutes } from "@pi-canopy/shared/routes";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { createUpdateService, type UpdateService } from "./update-service";

export function createUpdateFeature(
  options: Omit<Parameters<typeof createUpdateService>[0], "dataDir" | "log">,
): ServerFeature & { readonly service: () => UpdateService } {
  let service: UpdateService | undefined;
  return {
    name: "update",
    service() {
      if (service === undefined) throw new Error("update feature not booted");
      return service;
    },
    async routes({ api, log, paths }) {
      const updates = createUpdateService({ ...options, dataDir: paths.dataDir, log });
      service = updates;
      await updates.init();
      registerRoute<typeof contractRoutes.updateStatus, ApiEnv>(
        api,
        contractRoutes.updateStatus,
        () => updates.status(),
      );
      registerRoute<typeof contractRoutes.startUpdate, ApiEnv>(
        api,
        contractRoutes.startUpdate,
        async ({ body }) => {
          const result = await updates.start();
          switch (result.kind) {
            case "started":
              log.info({ requestId: body.requestId }, "server update started");
              return result.status;
            case "running":
              throw new ApiRouteError({
                status: 409,
                code: "update_running",
                message: "An update is already building or restarting.",
              });
            case "unavailable":
              throw new ApiRouteError({
                status: 409,
                code: "update_unavailable",
                message: result.reason,
              });
            default: {
              const exhaustive: never = result;
              return exhaustive;
            }
          }
        },
      );
    },
  };
}
