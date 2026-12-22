/** The routes that finish a node and take that back: complete, drop, reopen. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { AckOnce } from "../create/ack-once";
import type { CompleteNode } from "./complete-node";
import type { DropNode } from "./drop-nodes";
import type { ReopenNode } from "./reopen-node";

export function registerFinishRoutes({
  api,
  once,
  completeNode,
  dropNode,
  reopenNode,
}: {
  api: Hono<ApiEnv>;
  once: AckOnce;
  completeNode: CompleteNode;
  dropNode: DropNode;
  reopenNode: ReopenNode;
}): void {
  registerRoute<typeof contractRoutes.complete, ApiEnv>(
    api,
    contractRoutes.complete,
    ({ params: { id }, body }) =>
      once({
        route: "complete",
        threadId: id,
        requestId: body.requestId,
        work: () => completeNode(id, body),
      }),
  );
  registerRoute<typeof contractRoutes.drop, ApiEnv>(
    api,
    contractRoutes.drop,
    ({ params: { id }, body }) =>
      once({
        route: "drop",
        threadId: id,
        requestId: body.requestId,
        work: () => dropNode(id, body),
      }),
  );
  registerRoute<typeof contractRoutes.reopen, ApiEnv>(
    api,
    contractRoutes.reopen,
    ({ params: { id }, body: { requestId } }) =>
      once({ route: "reopen", threadId: id, requestId, work: () => reopenNode(id) }),
  );
}
