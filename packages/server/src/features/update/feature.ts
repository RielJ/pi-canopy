/**
 * `GET /server/update` and `POST /server/update`: the ⋯ menu's "build `main` and restart onto it".
 * See `update-service.ts`. POST answers 409 `update_running` while an update builds or restarts,
 * and 409 `update_unavailable` outside a supervised production release.
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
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
      api.get(apiRoutes.updateStatus.path, async (c) => c.json(await updates.status()));
      api.post(
        apiRoutes.startUpdate.path,
        zValidator("json", apiRoutes.startUpdate.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { requestId } = c.req.valid("json");
          const result = await updates.start();
          switch (result.kind) {
            case "started":
              log.info({ requestId }, "server update started");
              return c.json(result.status);
            case "running":
              return apiErrorResponse({
                status: 409,
                code: "update_running",
                message: "An update is already building or restarting.",
              });
            case "unavailable":
              return apiErrorResponse({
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
