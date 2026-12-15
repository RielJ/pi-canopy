/**
 * Settings' engine routes: the status panel and saving a deny-list. Both answer the full status, so
 * the page shows the saved list without a second request.
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import { badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { HostManager } from "@/features/engine/hosts/host-manager";
import type { DenyListStore } from "./deny-list";
import { engineStatus } from "./engine-status";

export function registerEngineStatusRoutes({
  api,
  hosts,
  denyLists,
}: {
  api: Hono<ApiEnv>;
  hosts: () => Promise<HostManager>;
  denyLists: () => DenyListStore;
}) {
  const status = apiRoutes.engineStatus;
  api.get(status.path, async (c) =>
    c.json(await engineStatus({ hosts: await hosts(), denyLists: denyLists() })),
  );

  const set = apiRoutes.setDenyList;
  api.put(
    set.path,
    zValidator("json", set.body, (r) => (r.success ? undefined : badRequest(r.error))),
    async (c) => {
      const { hostClass, entries } = c.req.valid("json");
      denyLists().set(hostClass, entries);
      return c.json(await engineStatus({ hosts: await hosts(), denyLists: denyLists() }));
    },
  );
}
