/**
 * `GET` and `PUT /projects/:id/engine` (option1-rewrite.md S41): the engine a project's next trees
 * run on. A change reaches only trees created after it; existing trees keep their engine.
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type ProjectEngineResponse } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import { badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { EngineSwitch } from "./engine-switch";

export function registerEngineRoutes(api: Hono<ApiEnv>, engines: () => EngineSwitch): void {
  const get = apiRoutes.getProjectEngine;
  api.get(
    get.path,
    zValidator("param", get.params, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) =>
      c.json({
        engine: engines().forNewTrees(c.req.valid("param").id),
      } satisfies ProjectEngineResponse),
  );
  const put = apiRoutes.putProjectEngine;
  api.put(
    put.path,
    zValidator("param", put.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", put.body, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) => {
      const { id } = c.req.valid("param");
      engines().setForNewTrees(id, c.req.valid("json").engine);
      return c.json({ engine: engines().forNewTrees(id) } satisfies ProjectEngineResponse);
    },
  );
}
