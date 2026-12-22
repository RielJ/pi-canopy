/** The Needs-you view of a node. Its answers go through the routes of the cards and asks. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { notFound } from "../cards/answer-card";
import type { NeedsYou } from "./needs-you";

export function registerNeedsYouRoutes({
  api,
  needsYou,
}: {
  api: Hono<ApiEnv>;
  needsYou: Pick<NeedsYou, "view">;
}): void {
  registerRoute<typeof contractRoutes.needsYou, ApiEnv>(
    api,
    contractRoutes.needsYou,
    ({ params }) => {
      const view = needsYou.view(params.id);
      if (view === undefined) throw notFound(`No thread ${params.id}`);
      return view;
    },
  );
}
